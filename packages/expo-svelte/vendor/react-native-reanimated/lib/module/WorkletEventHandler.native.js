'use strict';

import { registerEventHandler, unregisterEventHandler } from './core';
export class WorkletEventHandler {
  #registrationsByViewTag;
  constructor(worklet, eventNames) {
    this.worklet = worklet;
    this.eventNames = eventNames;
    this.#registrationsByViewTag = new Map();
  }
  updateEventHandler(newWorklet, newEvents) {
    this.worklet = newWorklet;
    this.eventNames = newEvents;
    for (const [viewTag, idsByProp] of this.#registrationsByViewTag) {
      for (const [propName, ids] of idsByProp) {
        ids.forEach(id => unregisterEventHandler(id));
        idsByProp.set(propName, this.#register(viewTag, propName));
      }
    }
  }
  registerForEvents(viewTag, propName) {
    const idsByProp = this.#registrationsByViewTag.get(viewTag) ?? new Map();
    idsByProp.set(propName, this.#register(viewTag, propName));
    this.#registrationsByViewTag.set(viewTag, idsByProp);
  }
  unregisterFromEvents(viewTag, propName) {
    const idsByProp = this.#registrationsByViewTag.get(viewTag);
    idsByProp?.get(propName)?.forEach(id => {
      unregisterEventHandler(id);
    });
    idsByProp?.delete(propName);
    if (idsByProp?.size === 0) {
      this.#registrationsByViewTag.delete(viewTag);
    }
  }
  #register(viewTag, propName) {
    const eventNames = this.eventNames.length > 0 || !propName ? this.eventNames : [propName];
    return eventNames.map(eventName => registerEventHandler(this.worklet, eventName, viewTag));
  }
}
//# sourceMappingURL=WorkletEventHandler.native.js.map