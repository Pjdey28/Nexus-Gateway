import amqp from "amqp-connection-manager";
import type { Channel as AmqpChannel, ChannelWrapper } from "amqp-connection-manager";
import type { ConsumeMessage, Options } from "amqplib";
import {
  context,
  propagation
} from "@opentelemetry/api";
import { z } from "zod";
import {
  consumerGroupForEvent,
  GatewayEventSchema,
  type ConsumerGroup,
  type GatewayEvent
} from "./events.js";

const EXCHANGES = {
  events: "nexus.events",
  retry: "nexus.retry",
  deadLetter: "nexus.dead"
} as const;

const QUEUES: Record<ConsumerGroup, string> = {
  analytics: "nexus.analytics",
  operations: "nexus.operations"
};

const MONITORED_QUEUES = new Set([
  ...Object.values(QUEUES),
  ...Object.values(QUEUES).map((queue) => `${queue}.retry`),
  ...Object.values(QUEUES).map((queue) => `${queue}.dead`)
]);

const queueMetricSchema = z.object({
  name: z.string(),
  messages_ready: z.number().int().nonnegative().default(0),
  messages_unacknowledged: z.number().int().nonnegative().default(0),
  consumers: z.number().int().nonnegative().default(0)
});

export interface RabbitMQConfig {
  hostname: string;
  port: number;
  tls?: boolean;
  username: string;
  password: string;
  vhost: string;
  managementUrl: string;
  heartbeatSeconds?: number;
  reconnectSeconds?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
  prefetch?: number;
  connectTimeoutMs?: number;
  log?: (
    level: "info" | "warn" | "error",
    fields: Record<string, unknown>,
    message: string
  ) => void;
}

export interface RabbitMQQueueMetrics {
  name: string;
  messagesReady: number;
  messagesUnacknowledged: number;
  consumers: number;
}

export interface RabbitMQClientMetrics {
  connected: boolean;
  connectionGeneration: number;
  published: number;
  processed: number;
  processingFailures: number;
  retries: number;
  deadLetters: number;
  publishFailures: number;
}

export type EventHandler = (event: GatewayEvent, deliveryAttempt: number) => Promise<void>;

export class RabbitMQClient {
  private connection?: ReturnType<typeof amqp.connect>;
  private publisher?: ChannelWrapper;
  private readonly consumers: ChannelWrapper[] = [];
  private closing = false;
  private readonly counters = {
    connectionGeneration: 0,
    published: 0,
    processed: 0,
    processingFailures: 0,
    retries: 0,
    deadLetters: 0,
    publishFailures: 0
  };
  private readonly config: RabbitMQConfig & Required<Omit<RabbitMQConfig, "log">>;

  constructor(config: RabbitMQConfig) {
    this.config = {
      tls: false,
      heartbeatSeconds: 30,
      reconnectSeconds: 5,
      retryDelayMs: 5000,
      maxAttempts: 5,
      prefetch: 20,
      connectTimeoutMs: 3000,
      ...config
    };
  }

  async start(): Promise<void> {
    if (this.connection) {
      return;
    }

    this.closing = false;
    this.connection = amqp.connect(
      {
        protocol: this.config.tls ? "amqps" : "amqp",
        hostname: this.config.hostname,
        port: this.config.port,
        username: this.config.username,
        password: this.config.password,
        vhost: this.config.vhost,
        heartbeat: this.config.heartbeatSeconds
      },
      {
        heartbeatIntervalInSeconds: this.config.heartbeatSeconds,
        reconnectTimeInSeconds: this.config.reconnectSeconds
      }
    );
    this.connection.on("connect", () => {
      this.counters.connectionGeneration += 1;
      this.log("info", {}, "RabbitMQ connection established");
    });
    this.connection.on("disconnect", ({ err }) => {
      if (!this.closing) {
        this.log("warn", { err }, "RabbitMQ connection interrupted; reconnecting");
      }
    });
    this.connection.on("connectFailed", ({ err }) => {
      if (!this.closing) {
        this.log("warn", { err }, "RabbitMQ connection attempt failed");
      }
    });

    this.publisher = this.connection.createChannel({
      name: "nexus-event-publisher",
      setup: (channel: AmqpChannel) => this.declareTopology(channel)
    });
    this.publisher.on("error", (err) => {
      if (!this.closing) {
        this.log("error", { err }, "RabbitMQ publisher channel failed");
      }
    });

    try {
      await this.connection.connect({ timeout: this.config.connectTimeoutMs });
      await this.publisher.waitForConnect();
    } catch (err) {
      this.log("warn", { err }, "RabbitMQ is unavailable; durable outbox delivery will retry");
    }
  }

  isConnected(): boolean {
    return this.connection?.isConnected() ?? false;
  }

  reconnect(): void {
    if (!this.connection) {
      throw new Error("RabbitMQClient.start() must be called before reconnect()");
    }
    this.connection.reconnect();
  }

  async publish(event: GatewayEvent): Promise<void> {
    const validatedEvent = GatewayEventSchema.parse(event);
    const group = consumerGroupForEvent(validatedEvent);
    const payload = Buffer.from(JSON.stringify(validatedEvent));

    try {
      await this.publishBuffer(
        EXCHANGES.events,
        group,
        payload,
        validatedEvent.id,
        this.traceHeaders(validatedEvent)
      );
      this.counters.published += 1;
    } catch (err) {
      this.counters.publishFailures += 1;
      throw err;
    }
  }

  async consume(group: ConsumerGroup, handler: EventHandler): Promise<void> {
    if (!this.connection) {
      throw new Error("RabbitMQClient.start() must be called before consume()");
    }

    const channelWrapper = this.connection.createChannel({
      name: `nexus-${group}-consumer`,
      setup: async (channel: AmqpChannel) => {
        await this.declareTopology(channel);
        await channel.prefetch(this.config.prefetch);
        await channel.consume(
          QUEUES[group],
          (message: ConsumeMessage | null) => {
            if (message) {
              void this.processDelivery(channel, group, message, handler);
            }
          },
          { noAck: false }
        );
      }
    });
    channelWrapper.on("error", (err) => {
      if (!this.closing) {
        this.log("error", { err, group }, "RabbitMQ consumer channel failed");
      }
    });
    this.consumers.push(channelWrapper);
  }

  async getQueueMetrics(): Promise<RabbitMQQueueMetrics[]> {
    const url = new URL(this.config.managementUrl);
    url.username = "";
    url.password = "";
    url.pathname =
      `${url.pathname.replace(/\/+$/, "")}/api/queues/${encodeURIComponent(this.config.vhost)}`;
    url.search = "";
    url.hash = "";
    const authorization = Buffer.from(`${this.config.username}:${this.config.password}`).toString("base64");
    const response = await fetch(url, {
      headers: { authorization: `Basic ${authorization}` }
    });
    if (!response.ok) {
      throw new Error(`RabbitMQ management API returned HTTP ${response.status}`);
    }

    const queues = z.array(queueMetricSchema).parse(await response.json());
    return queues
      .filter((queue) => MONITORED_QUEUES.has(queue.name))
      .map((queue) => ({
        name: queue.name,
        messagesReady: queue.messages_ready,
        messagesUnacknowledged: queue.messages_unacknowledged,
        consumers: queue.consumers
      }));
  }

  metrics(): RabbitMQClientMetrics {
    return {
      connected: this.isConnected(),
      ...this.counters
    };
  }

  async close(): Promise<void> {
    this.closing = true;
    const consumers = this.consumers.splice(0);
    const errors: unknown[] = [];
    for (const consumer of consumers) {
      try {
        await consumer.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await this.publisher?.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.connection?.close();
    } catch (error) {
      errors.push(error);
    }
    this.connection = undefined;
    this.publisher = undefined;
    if (errors.length) {
      throw new AggregateError(errors, "Failed to close RabbitMQ resources cleanly");
    }
  }

  private async declareTopology(channel: AmqpChannel): Promise<void> {
    await channel.assertExchange(EXCHANGES.events, "direct", { durable: true });
    await channel.assertExchange(EXCHANGES.retry, "direct", { durable: true });
    await channel.assertExchange(EXCHANGES.deadLetter, "direct", { durable: true });

    for (const group of ["analytics", "operations"] as const) {
      const queue = QUEUES[group];
      await channel.assertQueue(queue, {
        durable: true,
        arguments: {
          "x-dead-letter-exchange": EXCHANGES.deadLetter,
          "x-dead-letter-routing-key": group
        }
      });
      await channel.bindQueue(queue, EXCHANGES.events, group);
      await channel.assertQueue(`${queue}.retry`, {
        durable: true,
        arguments: {
          "x-message-ttl": this.config.retryDelayMs,
          "x-dead-letter-exchange": EXCHANGES.events,
          "x-dead-letter-routing-key": group
        }
      });
      await channel.bindQueue(`${queue}.retry`, EXCHANGES.retry, `${group}.retry`);
      await channel.assertQueue(`${queue}.dead`, { durable: true });
      await channel.bindQueue(`${queue}.dead`, EXCHANGES.deadLetter, group);
    }
  }

  private async publishBuffer(
    exchange: string,
    routingKey: string,
    content: Buffer,
    messageId: string,
    headers: Record<string, string>
  ): Promise<void> {
    if (!this.connection?.isConnected() || !this.publisher) {
      throw new Error("RabbitMQ is unavailable; event remains pending in the outbox");
    }
    await this.publisher.publish(exchange, routingKey, content, {
      persistent: true,
      mandatory: true,
      contentType: "application/json",
      messageId,
      timestamp: Date.now(),
      headers
    } satisfies Options.Publish);
  }

  private async processDelivery(
    channel: AmqpChannel,
    group: ConsumerGroup,
    message: ConsumeMessage,
    handler: EventHandler
  ): Promise<void> {
    const previousHeaders = message.properties.headers ?? {};
    const previousAttempt = this.headerAttempt(previousHeaders["x-retry-count"]);
    const deliveryAttempt = previousAttempt + 1;
    let payload: unknown;
    try {
      payload = JSON.parse(message.content.toString());
    } catch {
      await this.deadLetter(channel, message, group, "invalid_json", deliveryAttempt);
      return;
    }

    const parsed = GatewayEventSchema.safeParse(payload);
    if (!parsed.success) {
      await this.deadLetter(channel, message, group, "invalid_event", deliveryAttempt);
      return;
    }
    const event = parsed.data;

    try {
      await this.withTraceContext(event, () => handler(event, deliveryAttempt));
      channel.ack(message);
      this.counters.processed += 1;
    } catch (err) {
      this.counters.processingFailures += 1;
      this.log(
        "error",
        { err, eventId: event?.id ?? message.properties.messageId, group, deliveryAttempt },
        "RabbitMQ event processing failed"
      );
      if (deliveryAttempt >= this.config.maxAttempts) {
        await this.deadLetter(channel, message, group, "max_attempts_exceeded", deliveryAttempt);
        return;
      }

      try {
        await this.publishBuffer(
          EXCHANGES.retry,
          `${group}.retry`,
          message.content,
          message.properties.messageId ?? event?.id ?? "unknown",
          {
            ...this.stringHeaders(previousHeaders),
            "x-retry-count": String(deliveryAttempt),
            "x-failure-reason": this.errorMessage(err)
          }
        );
        channel.ack(message);
        this.counters.retries += 1;
      } catch (publishErr) {
        this.log(
          "error",
          { err: publishErr, eventId: event?.id, group },
          "Could not confirm retry publication; returning original message to queue"
        );
        this.nackRequeue(channel, message);
      }
    }
  }

  private async deadLetter(
    channel: AmqpChannel,
    message: ConsumeMessage,
    group: ConsumerGroup,
    reason: string,
    deliveryAttempt: number
  ): Promise<void> {
    try {
      await this.publishBuffer(
        EXCHANGES.deadLetter,
        group,
        message.content,
        message.properties.messageId ?? "invalid-event",
        {
          ...this.stringHeaders(message.properties.headers ?? {}),
          "x-dead-letter-reason": reason,
          "x-delivery-attempt": String(deliveryAttempt)
        }
      );
      channel.ack(message);
      this.counters.deadLetters += 1;
    } catch (err) {
      this.log("error", { err, group, reason }, "Could not confirm dead-letter publication");
      this.nackRequeue(channel, message);
    }
  }

  private traceHeaders(event: GatewayEvent): Record<string, string> {
    return {
      ...(event.traceparent ? { traceparent: event.traceparent } : {}),
      ...(event.tracestate ? { tracestate: event.tracestate } : {})
    };
  }

  private async withTraceContext<T>(event: GatewayEvent, callback: () => Promise<T>): Promise<T> {
    const headers: Record<string, string> = this.traceHeaders(event);
    const activeContext = propagation.extract(context.active(), headers);
    return context.with(activeContext, callback);
  }

  private headerAttempt(value: unknown): number {
    const attempt = typeof value === "number" ? value : Number(value ?? 0);
    return Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
  }

  private stringHeaders(headers: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(
      Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    );
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message.slice(0, 512) : "Unknown event processing error";
  }

  private nackRequeue(channel: AmqpChannel, message: ConsumeMessage): void {
    try {
      channel.nack(message, false, true);
    } catch (err) {
      this.log("warn", { err, messageId: message.properties.messageId }, "Unable to requeue RabbitMQ message");
    }
  }

  private log(
    level: "info" | "warn" | "error",
    fields: Record<string, unknown>,
    message: string
  ): void {
    if (this.config.log) {
      this.config.log(level, fields, message);
      return;
    }
    const output = JSON.stringify({
      level,
      message,
      ...fields,
      ...(fields.err instanceof Error
        ? { err: { message: fields.err.message, stack: fields.err.stack } }
        : {})
    });
    (level === "info" ? process.stdout : process.stderr).write(`${output}\n`);
  }
}
