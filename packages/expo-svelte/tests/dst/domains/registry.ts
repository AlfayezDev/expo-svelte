import type { DstDomain, DstOp } from "../kernel/index.ts";
import { fabricVisualDomain } from "./fabric-visual.ts";
import { fetchWebsocketDomain } from "./fetch-websocket.ts";
import { listViewportHoldDomain } from "./list-viewport-hold.ts";
import { motionGesturesDomain } from "./motion-gestures.ts";
import { pushLifecycleDomain } from "./push-lifecycle.ts";
import { routerNavDomain } from "./router-nav.ts";
import { updatesCrashloopDomain } from "./updates-crashloop.ts";

export const DOMAINS: readonly DstDomain<DstOp>[] = [
  fabricVisualDomain as DstDomain<DstOp>,
  routerNavDomain as DstDomain<DstOp>,
  listViewportHoldDomain as DstDomain<DstOp>,
  pushLifecycleDomain as DstDomain<DstOp>,
  fetchWebsocketDomain as DstDomain<DstOp>,
  updatesCrashloopDomain as DstDomain<DstOp>,
  motionGesturesDomain as DstDomain<DstOp>,
];

export const DOMAIN_NAMES = DOMAINS.map((d) => d.name);

export function getDomain(name: string): DstDomain<DstOp> {
  const found = DOMAINS.find((d) => d.name === name);
  if (!found) {
    throw new Error(`Unknown DST domain "${name}". Available: ${DOMAIN_NAMES.join(", ")}`);
  }
  return found;
}
