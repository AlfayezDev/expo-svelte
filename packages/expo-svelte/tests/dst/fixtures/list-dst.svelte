<script lang="ts">
  import List from "../../../src/components/List.svelte";

  export type Row = { id: string; label: string };

  let {
    items = [] as Row[],
    rowHeight = 40,
    onEnd = () => {},
  }: {
    items?: Row[];
    rowHeight?: number;
    onEnd?: () => void;
  } = $props();

  let listItems = $state<Row[]>(items);

  export function setItems(next: Row[]): void {
    listItems = next;
  }
</script>

<List
  items={listItems}
  keyOf={(item) => item.id}
  {rowHeight}
  overscan={4}
  onEndReached={onEnd}
>
  {#snippet row(item)}
    <native-text data-id={item.id}>{item.label}</native-text>
  {/snippet}
</List>
