export interface ErrorDetails {
  [key: string]: unknown;
}

export interface SerializedHttpError {
  statusCode: number;
  code: string;
  message: string;
  details?: ErrorDetails;
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: ErrorDetails
  ) {
    super(message);
    this.name = "HttpError";
  }

  toJSON(): SerializedHttpError {
    const response: SerializedHttpError = {
      statusCode: this.statusCode,
      code: this.code,
      message: this.message
    };
    if (this.details !== undefined) {
      response.details = this.details;
    }
    return response;
  }
}
