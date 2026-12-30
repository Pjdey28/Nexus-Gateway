import ipaddr from "ipaddr.js";

export function isIpNetwork(value: string): boolean {
  try {
    if (value.includes("/")) {
      ipaddr.parseCIDR(value);
    } else {
      ipaddr.parse(value);
    }
    return true;
  } catch {
    return false;
  }
}

function matchesNetwork(clientIp: string, network: string): boolean {
  try {
    const client = ipaddr.process(clientIp);
    if (network.includes("/")) {
      const [address, prefix] = ipaddr.parseCIDR(network);
      return client.kind() === address.kind() && client.match(address, prefix);
    }
    const address = ipaddr.process(network);
    const fullPrefix = address.kind() === "ipv4" ? 32 : 128;
    return client.kind() === address.kind() && client.match(address, fullPrefix);
  } catch {
    return false;
  }
}

export function isClientIpAllowed(
  clientIp: string,
  allowedNetworks: string[],
  deniedNetworks: string[]
): boolean {
  if (deniedNetworks.some((network) => matchesNetwork(clientIp, network))) {
    return false;
  }
  return allowedNetworks.length === 0 ||
    allowedNetworks.some((network) => matchesNetwork(clientIp, network));
}
