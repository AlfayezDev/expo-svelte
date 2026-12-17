import { type Snippet } from "svelte";
type $$ComponentProps = {
    /** Whether the portal content is currently mounted in `<PortalHost>`. Default `true`. */
    open?: boolean;
    /** Z-order layer priority (higher renders on top; e.g. sheets < menus < lightboxes < toasts). Default `0`. */
    layer?: number;
    /** When `true`, hides underlying app content and lower portal layers from TalkBack and VoiceOver. Default `false`. */
    modal?: boolean;
    /** Called when Android hardware Back is pressed while this portal is the topmost closable overlay. */
    onRequestClose?: () => void;
    /** When `true`, dismisses an open software keyboard on the first Back press before invoking `onRequestClose`. */
    dismissKeyboardOnBack?: boolean;
    children?: Snippet;
};
declare const Portal: import("svelte").Component<$$ComponentProps, {}, "">;
type Portal = ReturnType<typeof Portal>;
export default Portal;
