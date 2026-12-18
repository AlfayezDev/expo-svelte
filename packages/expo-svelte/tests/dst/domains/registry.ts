import type { DstDomain, DstOp } from "../kernel/index.ts";
import { fabricHostDomain } from "./fabric-host.ts";
import { fetchWebsocketDomain } from "./fetch-websocket.ts";
import { listVsyncDomain } from "./list-vsync.ts";
import { pushClientDomain } from "./push-client.ts";
import { routerPortalDomain } from "./router-portal.ts";
import { storageGeoDomain } from "./storage-geo.ts";
import { updatesClientDomain } from "./updates-client.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous op unions registered in one table
export const DOMAINS: readonly DstDomain<any>[] = [
  fabricHostDomain,
  routerPortalDomain,
  listVsyncDomain,
  pushClientDomain,
  fetchWebsocketDomain,
  updatesClientDomain,
  storageGeoDomain,
];

export const DOMAIN_NAMES: readonly string[] = DOMAINS.map((d) => d.name);

export function getDomain(name: string): DstDomain<DstOp> {
  const found = DOMAINS.find((d) => d.name === name);
  if (!found) {
    throw new Error(`Unknown DST domain "${name}". Available: ${DOMAIN_NAMES.join(", ")}`);
  }
  return found;
}
