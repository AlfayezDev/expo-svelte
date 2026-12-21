<script>
  import { inTabPane } from "../../../src/runtime/navigation.ts";
  let { name } = $props();
  (globalThis.__paneProbe ??= {})[name] = inTabPane();
</script>
<native-view testID={`probe-${name}`}></native-view>
