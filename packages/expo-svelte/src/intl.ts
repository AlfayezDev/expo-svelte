/**
 * `hermes-intl` (dependency of `expo-svelte`) adds the Intl constructors Hermes lacks (PluralRules, RelativeTimeFormat, ListFormat, Locale) from a
 * native ICU4X module. Its install costs 55–70 ms on a mid-range phone (a synchronous `I18nManager.getConstants` call
 * plus the ICU data), so it waits for the first call to one of those constructors: until then each name is a
 * lazy constructor wrapper (a data property rather than a self-deleting getter that mutates `Intl` mid-`new` on Hermes)
 * that runs the install and delegates to the real constructor.
 */
import { mark } from "./boot-marks.ts";

const NAMES = ["PluralRules", "RelativeTimeFormat", "ListFormat", "Locale"] as const;
type IntlName = (typeof NAMES)[number];
type IntlTable = Record<string, unknown>;

const placeholders = new Map<IntlName, unknown>();

function intlTable(): IntlTable {
  // TypeScript's `Intl` namespace has no index signature; at runtime `globalThis.Intl` is a plain object.
  return globalThis.Intl as unknown as IntlTable;
}

let installed = false;
function install(): void {
  if (installed) return;
  installed = true;
  const table = intlTable();
  for (const name of NAMES) {
    if (table[name] === placeholders.get(name)) delete table[name];
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("hermes-intl");
  mark("intl");
}

function makeLazy(name: IntlName): unknown {
  const Lazy = function (this: unknown, ...args: unknown[]) {
    install();
    const Real = intlTable()[name] as
      | (new (...params: unknown[]) => unknown)
      | undefined;
    if (typeof Real !== "function") {
      throw new TypeError(`Intl.${name} is not available`);
    }
    if (new.target) {
      if (new.target === Lazy) return new Real(...args);
      return Reflect.construct(Real, args, new.target);
    }
    // ECMA-402 constructors also allow non-`new` invocation; `typeof Real === "function"` is checked above.
    return (Real as unknown as (...params: unknown[]) => unknown).apply(this, args);
  };
  Object.defineProperty(Lazy, "name", { value: name, configurable: true });
  Object.defineProperty(Lazy, "supportedLocalesOf", {
    configurable: true,
    writable: true,
    enumerable: false,
    value(...args: unknown[]) {
      install();
      const Real = intlTable()[name] as
        | { supportedLocalesOf?: (...params: unknown[]) => unknown }
        | undefined;
      return Real?.supportedLocalesOf?.(...args);
    },
  });
  return Lazy;
}

if (typeof Intl === "object" && Intl !== null) {
  const table = intlTable();
  for (const name of NAMES) {
    if (name in table) continue;
    const placeholder = makeLazy(name);
    placeholders.set(name, placeholder);
    Object.defineProperty(table, name, {
      configurable: true,
      writable: true,
      enumerable: false,
      value: placeholder,
    });
  }
}
