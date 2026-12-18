#pragma once

// Thin C ABI (`DirectCoreCAPI.h`) wrapping `DirectEngineCore` for:
//   - Linux ASan+UBSan+LSan single-seed E2E DST (`bun:ffi` / native harness)
//   - Clean cross-language FFI without exposing C++ STL or Yoga types across `.so` boundaries.

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct SvelteCoreHandle SvelteCoreHandle;

typedef struct SvelteLayoutRect {
  float x;
  float y;
  float width;
  float height;
} SvelteLayoutRect;

SvelteCoreHandle *svelte_core_create(void);
void svelte_core_destroy(SvelteCoreHandle *core);

uint8_t svelte_core_create_surface(
    SvelteCoreHandle *core,
    int32_t surface_id,
    float width_dp,
    float height_dp,
    float density,
    float font_scale,
    int32_t rtl);

uint8_t svelte_core_set_surface_config(
    SvelteCoreHandle *core,
    int32_t surface_id,
    float width_dp,
    float height_dp,
    float density,
    float font_scale,
    int32_t rtl);

uint8_t svelte_core_destroy_surface(SvelteCoreHandle *core, int32_t surface_id);

uint8_t svelte_core_load_atom_pool(
    SvelteCoreHandle *core,
    const int32_t *ops,
    uint32_t op_count,
    const uint32_t *offsets,
    const uint32_t *lengths,
    const uint32_t *meta_flags,
    uint32_t atom_count,
    const char *const *strings,
    uint32_t string_count);

uint8_t svelte_core_exec_commands(
    SvelteCoreHandle *core,
    const int32_t *cmds,
    uint32_t cmd_count,
    const char *const *strings,
    uint32_t string_count);

uint8_t svelte_core_commit(SvelteCoreHandle *core, int32_t surface_id, uint64_t tx_seq);

uint32_t svelte_core_last_batch_ops_len(const SvelteCoreHandle *core);
const int32_t *svelte_core_last_batch_ops_ptr(const SvelteCoreHandle *core);
uint32_t svelte_core_last_batch_strings_len(const SvelteCoreHandle *core);
const char *svelte_core_last_batch_string_at(const SvelteCoreHandle *core, uint32_t idx);

uint8_t svelte_core_reclaim_slots(SvelteCoreHandle *core, const uint16_t *slots, uint32_t count);
void svelte_core_update_scroll_offset(SvelteCoreHandle *core, int32_t tag, float x_dp, float y_dp);
int32_t svelte_core_get_bounding_rect(
    const SvelteCoreHandle *core,
    int32_t tag,
    int32_t include_transform,
    SvelteLayoutRect *out_rect);
uint64_t svelte_core_state_digest(const SvelteCoreHandle *core);
uint32_t svelte_core_live_node_count(const SvelteCoreHandle *core);
uint32_t svelte_core_yoga_node_count(const SvelteCoreHandle *core);
void svelte_core_assert_invariants(const SvelteCoreHandle *core);
void svelte_core_set_dst_mutant(SvelteCoreHandle *core, uint32_t mutant_id);

#ifdef __cplusplus
}
#endif
