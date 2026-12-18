<script lang="ts">
  export type BoxSpec = {
    bg: string;
    opacity: number;
    radius: number;
    padding: number;
    showExtraChild: boolean;
    activeBg: string;
    disabled: boolean;
  };

  let box = $state<BoxSpec>({
    bg: "#ffffff",
    opacity: 1,
    radius: 8,
    padding: 12,
    showExtraChild: false,
    activeBg: "#dbeafe",
    disabled: false,
  });

  let multiline = $state(false);
  let inputText = $state("hello");

  export function setBox(next: Partial<BoxSpec>): void {
    box = { ...box, ...next };
  }

  export function setMultiline(next: boolean): void {
    multiline = next;
  }

  export function setInputText(next: string): void {
    inputText = next;
  }
</script>

<native-view nativeProps={{ testID: "root" }}>
  <native-view
    nativeProps={{ testID: "box" }}
    nativeStyle={{
      backgroundColor: box.bg,
      opacity: box.opacity,
      borderRadius: box.radius,
      padding: box.padding,
    }}
  >
    {#if box.showExtraChild}
      <native-view nativeProps={{ testID: "extra" }} nativeStyle={{ opacity: 0.9 }} />
    {/if}
  </native-view>
  <native-input
    nativeProps={{ testID: "input", multiline, text: inputText }}
    nativeStyle={{ backgroundColor: "#ffffff", opacity: 1 }}
  />
</native-view>
