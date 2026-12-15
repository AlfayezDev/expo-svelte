<script>
  import { direction } from "../../../src/direction.ts";
  let { readers = 1 } = $props();
  const indexes = $derived(Array.from({ length: readers }, (_, index) => index));
</script>
{#each indexes as index (index)}
  <native-view testID={`${index}:${direction.current}`}></native-view>
{/each}
