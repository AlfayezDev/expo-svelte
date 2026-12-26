<script lang="ts">
  import { View } from "expo-svelte";
  let { style, rest }: { style: object; rest: { style: object } } = $props();
  const plain = {};
</script>

<View testID="named" style={style} />
<View testID="shorthand" {style} />
<View testID="named-spread" {...plain} style={style} />
<View testID="shorthand-spread" {...plain} {style} />
<View testID="in-spread" {...rest} />
<View testID="spread-loses" {...rest} style={{ height: 1 }} />
<View testID="spread-wins" style={{ height: 1 }} {...rest} />
<div data-testid="html-shorthand" {style}></div>
<div data-testid="html-in-spread" {...rest}></div>
