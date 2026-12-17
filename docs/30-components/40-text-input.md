---
title: TextInput
group: Basics
video: text-input
---

`TextInput` is a native text field, single-line or multi-line. Bind its `value` to a variable, as you would an `input` on the web. The platform draws it, so it has the system keyboard, selection, autocorrect and autofill.

```svelte
<!--- file: src/routes/+mobile.svelte --->
<script lang="ts">
	import { Screen, Text, TextInput, View } from 'expo-svelte';

	let name = $state('');
</script>

<Screen title="Your name">
	<View style={{ padding: 20, gap: 12 }}>
		<TextInput
			bind:value={name}
			placeholder="Name"
			placeholderTextColor="#9ca3af"
			autoCapitalize="words"
			accessibilityLabel="Name"
			style={{ minHeight: 48, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: '#d1d5db', fontSize: 16 }}
		/>
		<Text>{name === '' ? 'Nothing typed yet.' : `Hello, ${name}`}</Text>
	</View>
</Screen>
```

A `TextInput` has no border or padding of its own. Give it a style, and a `minHeight` of 48 so it's easy to tap.

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | `''` | The text. Use `bind:value` to keep a variable and the field in step. |
| `onChangeText` | `(text: string) => void` | | Called on every edit, after the bound `value` is updated. |
| `onChange` | `(event) => void` | | Called on every edit before `onChangeText`, with `event.nativeEvent.text` and `eventCount`. It doesn't replace `onChangeText` or `bind:value`. |
| `placeholder` | `string` | | Shown while the field is empty. |
| `placeholderTextColor` | `string` | a grey of the mode | The placeholder's colour: without one, the system's placeholder grey on iOS and 40 % of the mode's text colour on Android. The typed text's is `style.color`, and without one it is the system's text colour in the app's light or dark mode, as a `Text`'s. |
| `multiline` | `boolean` | `false` | Allows several lines. Return inserts a line break instead of submitting. |
| `maxLength` | `number` | | The most characters the field accepts. |
| `editable` | `boolean` | `true` | `false` makes the field read-only. |
| `readOnly` | `boolean` | | The web's name: `readOnly` wins over `editable`. |
| `keyboardType` | `'default' \| 'email-address' \| 'numeric' \| 'phone-pad' \| 'number-pad' \| 'decimal-pad' \| 'url'` | `'default'` | Which keyboard opens. |
| `inputMode` | `'none' \| 'text' \| 'decimal' \| 'numeric' \| 'tel' \| 'search' \| 'email' \| 'url'` | | The web's name for the keyboard. It wins over `keyboardType`, and `'none'` opens no keyboard. |
| `secureTextEntry` | `boolean` | `false` | Hides the text, for passwords. |
| `autoCapitalize` | `'none' \| 'sentences' \| 'words' \| 'characters'` | `'sentences'` | Which letters the keyboard capitalises. |
| `autoCorrect` | `boolean` | `true` | Autocorrect. Turn it off for email addresses and user names. |
| `autoComplete`, `textContentType` | `string` | | What the field holds (`'email'`, `'current-password'`, `'new-password'`, `'one-time-code'`, `'off'`, ...), for autofill and password managers. As in React Native, `autoComplete` is Android's autofill hint and becomes `textContentType` on iOS; a `textContentType` you set wins there. |
| `returnKeyType` | `'done' \| 'go' \| 'next' \| 'search' \| 'send'` | | The label of the return key. |
| `enterKeyHint` | `'enter' \| 'done' \| 'go' \| 'next' \| 'previous' \| 'search' \| 'send'` | | The web's name for the return key. It wins over `returnKeyType`. |
| `selection` | `{ start: number; end?: number }` | | Selects that range, or puts the caret at `start` when there is no `end`. It applies when the field mounts and when `selection` changes. In between, the user moves the caret as usual. |
| `onSubmitEditing` | `(event) => void` | | The return key was pressed, in a single-line field. |
| `onContentSizeChange` | `(event) => void` | | The size of the text changed: when the field first lays out, and when an edit adds or removes a line. `event.nativeEvent.contentSize` is `{ width, height }`. A composer that grows with its text sets its height from it. |
| `onScroll` | `(event) => void` | | The text scrolled inside the field, because the caret moved out of view or the user dragged. `event.nativeEvent.contentOffset` is `{ x, y }`. |
| `onFocus`, `onBlur` | `(event) => void` | | The field gained or lost focus. |
| `autoFocus` | `boolean` | `false` | Focuses the field, and opens the keyboard, when it mounts. |
| `ref` | `(handle \| null) => void` | | Receives the field's handle. See [ref](#ref). |
| `style` | `TextStyle` | | Text style and layout. |
| `class` | `ClassValue` | | A list of classes (a string, an array, or an object, as on a DOM element in Svelte). Their style goes under `style`, which wins. Needs the `css` option ([Classes](styling#classes)). |
| `conversationContext` | `readonly unknown[]` | | Experimental (iOS 18.4+ / RN-next). Conversation history passed to the native Smart Replies keyboard suggestion engine. |
| `onInsertInputSuggestion` | `(event: { nativeEvent?: { text?: string } }) => void` | | Experimental (iOS 18.4+ / RN-next). Fires when the user accepts a native keyboard reply suggestion. |
| `accessibilityLabel` | `string` | | What a screen reader calls the field. A placeholder isn't a label. |

It also takes the other props of React Native's [`TextInput`](https://reactnative.dev/docs/textinput).

## ref

The handle has the methods of React Native's `TextInput`:

| Method | Description |
| --- | --- |
| `focus()` | Focuses the field and opens the keyboard. |
| `blur()` | Takes the focus away and closes the keyboard. |
| `measure(callback)` | As on a [`View`](view#ref). |

`clear()` isn't there: set the bound value to `''` instead.

A form that moves from field to field when the user presses return:

```svelte
<script lang="ts">
	import { TextInput, View } from 'expo-svelte';

	let email = $state('');
	let password = $state('');
	let passwordField: { focus(): void } | null = null;

	function submit() {
		console.log(email, password);
	}
</script>

<View style={{ gap: 12 }}>
	<TextInput
		bind:value={email}
		keyboardType="email-address"
		autoCapitalize="none"
		autoCorrect={false}
		autoComplete="email"
		returnKeyType="next"
		onSubmitEditing={() => passwordField?.focus()}
		placeholder="Email"
		accessibilityLabel="Email"
	/>
	<TextInput
		bind:value={password}
		ref={(handle) => (passwordField = handle)}
		secureTextEntry
		autoComplete="password"
		returnKeyType="done"
		onSubmitEditing={submit}
		placeholder="Password"
		accessibilityLabel="Password"
	/>
</View>
```

## Forms and the keyboard

- Put a form in a [`KeyboardAvoidingView`](keyboard-avoiding-view) so the keyboard doesn't cover the field being edited.
- In a [`ScrollView`](scroll-view), set `keyboardShouldPersistTaps="handled"`: otherwise the first tap on a button while the keyboard is open only closes the keyboard.
- `Keyboard.dismiss()` from `expo-svelte/platform` closes the keyboard from code.
- A remote function's `form` gives the props of a field to spread onto a `TextInput`: see [loading data](loading-data).
