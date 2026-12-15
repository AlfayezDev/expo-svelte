/**
 * An HTML `<input>` or `<textarea>` as a `TextInput`, when the app runs: the lowering of HTML elements (`lower-html.ts`) makes the element a `TextInput` marked `nativeHtml` and leaves
 * its attributes as they are, and the component works them out here (`TextInput.svelte`). So what the web writes means the same whether it is written on the element or comes from
 * a `{...rest}` that a component of the app passes down, and a `type={expression}` is looked at when it changes.
 *
 * `type` is the keyboard and what the platform may fill in (`INPUT_TYPES`), under any HTML attribute or native prop the element has; `disabled` and `readonly` are `editable`,
 * `maxlength`, `rows`, `autofocus`, `autocomplete`, `autocapitalize`, `inputmode` and `enterkeyhint` are the props of those names (which `text-input-props.ts` makes native), `oninput` is `onChangeText`, `onchange` is `onEndEditing`, `onkeydown`
 * and `onkeyup` are `onKeyPress`, and Enter in a single-line input is a submission of the form it is in. The events have the fields web code reads (`currentTarget.value`, `key`).
 */
import { styleText } from "./html-style.ts";
import { hostInputEvent, hostKeyEvent, hostSubmit } from "./renderer.ts";

/** What the `type` of an `<input>` means for a `TextInput`: the props it implies. `autoComplete` is an HTML token, which `text-input-props.ts` makes Android's or iOS's. */
export const INPUT_TYPES: Readonly<Record<string, Readonly<Record<string, string | boolean>>>> = {
  text: {},
  email: { keyboardType: "email-address", autoComplete: "email", autoCapitalize: "none" },
  password: { secureTextEntry: true, autoComplete: "current-password", autoCapitalize: "none" },
  number: { keyboardType: "numeric" },
  search: { returnKeyType: "search" },
  url: { keyboardType: "url", autoCapitalize: "none" },
  tel: { keyboardType: "phone-pad", autoComplete: "tel" },
};

const none: Readonly<Record<string, string | boolean>> = Object.freeze({});

/** The props of an input `type` (any case); a type that is not a text input's (and `undefined`) implies none. */
export function inputTypeProps(type: unknown): Readonly<Record<string, string | boolean>> {
  return (typeof type === "string" && Object.hasOwn(INPUT_TYPES, type.toLowerCase()) ? INPUT_TYPES[type.toLowerCase()] : undefined) ?? none;
}

// biome-ignore lint/suspicious/noExplicitAny: the props of an element, whatever its author wrote
type Props = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the props of an element, whatever its author wrote

/** What an HTML attribute is called for a `TextInput`. */
const RENAMES: Record<string, string> = {
  autofocus: "autoFocus", autocomplete: "autoComplete", autocapitalize: "autoCapitalize", inputmode: "inputMode", enterkeyhint: "enterKeyHint",
  onfocus: "onFocus", onblur: "onBlur",
};

/** The handler that runs the web handler first and the native one of the same event as well, in that order. */
function both(first: ((event: unknown) => void) | undefined, second: ((event: unknown) => void) | undefined): ((event: unknown) => void) | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return (event) => { first(event); second(event); };
}

/**
 * The props a `TextInput` takes for the attributes of an HTML input. `onChangeText` is separate: the component runs it with its own (the `bind:value` write comes first).
 */
export function htmlTextInput(attributes: Props): { props: Props; onChangeText: ((text: string) => void) | undefined } {
  const { type, disabled, readonly, maxlength, rows, oninput, onchange, onkeydown, onkeyup, style, ...rest } = attributes;
  // What the element sets goes over what its type implies, but a prop that is `undefined` (`secureTextEntry={maybe}` with nothing yet) sets nothing: the type's still holds, as a missing attribute would leave it.
  const props: Props = { ...inputTypeProps(type) };
  for (const key in rest) if (rest[key] !== undefined) props[key] = rest[key];
  // An HTML attribute goes over what the type implies (`type="password" autocomplete="new-password"`), and under the native prop of the same meaning the element sets itself.
  for (const web in RENAMES) {
    if (!(web in props)) continue;
    const native = RENAMES[web] as string;
    if (rest[native] === undefined) props[native] = props[web];
    delete props[web];
  }
  // Either one makes the field read-only; preserve the `disabled` vs `readonly` distinction so `disabled:` CSS only activates when disabled (not readonly).
  if (disabled) props.nativeDisabled = true;
  if (readonly) props.nativeReadOnly = true;
  if ((disabled !== undefined || readonly !== undefined) && props.editable === undefined && props.readOnly === undefined) props.editable = !(disabled || readonly);
  if (maxlength !== undefined && props.maxLength === undefined && Number.isFinite(Number(maxlength))) props.maxLength = Number(maxlength);
  if (rows !== undefined && props.numberOfLines === undefined && Number.isFinite(Number(rows))) props.numberOfLines = Number(rows);
  if (style !== undefined && style !== null) props.style = typeof style === "string" ? styleText(style) : style;
  const element = { name: typeof rest.name === "string" ? rest.name : undefined, id: typeof rest.id === "string" ? rest.id : undefined, type: typeof type === "string" ? type : "text" };
  if (typeof onchange === "function") props.onEndEditing = both((event) => onchange(hostInputEvent("change", (event as { nativeEvent?: { text?: string } } | undefined)?.nativeEvent?.text, element)), props.onEndEditing);
  if (typeof onkeydown === "function" || typeof onkeyup === "function") {
    props.onKeyPress = both((event) => {
      if (typeof onkeydown === "function") onkeydown(hostKeyEvent("keydown", event));
      if (typeof onkeyup === "function") onkeyup(hostKeyEvent("keyup", event));
    }, props.onKeyPress);
  }
  // Enter in a single-line input submits the form above it, unless the key press of Enter was prevented.
  if (props.multiline !== true && props.onSubmitEditing === undefined) props.onSubmitEditing = (event: unknown) => hostSubmit(event, true);
  return { props, onChangeText: typeof oninput === "function" ? (text) => oninput(hostInputEvent("input", text, element)) : undefined };
}
