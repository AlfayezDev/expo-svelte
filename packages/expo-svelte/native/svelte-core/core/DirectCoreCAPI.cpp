#include "DirectCoreCAPI.h"
#include "DirectEngineCore.h"

#include <string>
#include <vector>

struct SvelteCoreHandle {
  expo::sveltecore::DirectEngineCore core{};
  expo::sveltecore::OutBatch lastBatch{};
};

extern "C" {

SvelteCoreHandle *svelte_core_create(void) {
  return new SvelteCoreHandle();
}

void svelte_core_destroy(SvelteCoreHandle *handle) {
  delete handle;
}

uint8_t svelte_core_create_surface(
    SvelteCoreHandle *handle,
    int32_t surface_id,
    float width_dp,
    float height_dp,
    float density,
    float font_scale,
    int32_t rtl) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  return static_cast<uint8_t>(
      handle->core.createSurface(surface_id, width_dp, height_dp, density, font_scale, rtl != 0));
}

uint8_t svelte_core_set_surface_config(
    SvelteCoreHandle *handle,
    int32_t surface_id,
    float width_dp,
    float height_dp,
    float density,
    float font_scale,
    int32_t rtl) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  return static_cast<uint8_t>(
      handle->core.setSurfaceConfig(surface_id, width_dp, height_dp, density, font_scale, rtl != 0));
}

uint8_t svelte_core_destroy_surface(SvelteCoreHandle *handle, int32_t surface_id) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  return static_cast<uint8_t>(handle->core.destroySurface(surface_id, &handle->lastBatch));
}

uint8_t svelte_core_load_atom_pool(
    SvelteCoreHandle *handle,
    const int32_t *ops,
    uint32_t op_count,
    const uint32_t *offsets,
    const uint32_t *lengths,
    const uint32_t *meta_flags,
    uint32_t atom_count,
    const char *const *strings,
    uint32_t string_count) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  std::vector<std::string> strVec;
  strVec.reserve(string_count);
  for (uint32_t i = 0; i < string_count; ++i) {
    strVec.emplace_back(strings && strings[i] ? strings[i] : "");
  }
  return static_cast<uint8_t>(handle->core.atomPool().load(
      ops, op_count, offsets, lengths, meta_flags, atom_count, strVec.data(), string_count));
}

uint8_t svelte_core_exec_commands(
    SvelteCoreHandle *handle,
    const int32_t *cmds,
    uint32_t cmd_count,
    const char *const *strings,
    uint32_t string_count) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  std::vector<std::string> strVec;
  strVec.reserve(string_count);
  for (uint32_t i = 0; i < string_count; ++i) {
    strVec.emplace_back(strings && strings[i] ? strings[i] : "");
  }
  return static_cast<uint8_t>(
      handle->core.execCommands(cmds, cmd_count, strVec.data(), string_count, &handle->lastBatch));
}

uint8_t svelte_core_commit(SvelteCoreHandle *handle, int32_t surface_id, uint64_t tx_seq) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  return static_cast<uint8_t>(handle->core.commit(surface_id, tx_seq, handle->lastBatch));
}

uint32_t svelte_core_last_batch_ops_len(const SvelteCoreHandle *handle) {
  return handle ? static_cast<uint32_t>(handle->lastBatch.ops.size()) : 0u;
}

const int32_t *svelte_core_last_batch_ops_ptr(const SvelteCoreHandle *handle) {
  return handle ? handle->lastBatch.ops.data() : nullptr;
}

uint32_t svelte_core_last_batch_strings_len(const SvelteCoreHandle *handle) {
  return handle ? static_cast<uint32_t>(handle->lastBatch.strings.size()) : 0u;
}

const char *svelte_core_last_batch_string_at(const SvelteCoreHandle *handle, uint32_t idx) {
  if (!handle || idx >= handle->lastBatch.strings.size()) return nullptr;
  return handle->lastBatch.strings[idx].c_str();
}

uint8_t svelte_core_reclaim_slots(SvelteCoreHandle *handle, const uint16_t *slots, uint32_t count) {
  if (!handle) return static_cast<uint8_t>(expo::sveltecore::CoreStatus::SurfaceNotFound);
  return static_cast<uint8_t>(handle->core.reclaimSlots(slots, count));
}

void svelte_core_update_scroll_offset(SvelteCoreHandle *handle, int32_t tag, float x_dp, float y_dp) {
  if (handle) handle->core.updateScrollOffset(tag, x_dp, y_dp);
}

int32_t svelte_core_get_bounding_rect(
    const SvelteCoreHandle *handle,
    int32_t tag,
    int32_t include_transform,
    SvelteLayoutRect *out_rect) {
  if (!handle || !out_rect) return 0;
  expo::sveltecore::LayoutRect r{};
  if (!handle->core.getBoundingClientRect(tag, include_transform != 0, r)) return 0;
  out_rect->x = r.x;
  out_rect->y = r.y;
  out_rect->width = r.width;
  out_rect->height = r.height;
  return 1;
}

uint64_t svelte_core_state_digest(const SvelteCoreHandle *handle) {
  return handle ? handle->core.stateDigest64() : 0ULL;
}

uint32_t svelte_core_live_node_count(const SvelteCoreHandle *handle) {
  return handle ? handle->core.arena().liveCount() : 0u;
}

uint32_t svelte_core_yoga_node_count(const SvelteCoreHandle *handle) {
  return handle ? handle->core.yogaAllocatedCount() : 0u;
}

void svelte_core_assert_invariants(const SvelteCoreHandle *handle) {
  if (handle) handle->core.assertInvariants();
}

void svelte_core_set_dst_mutant(SvelteCoreHandle *handle, uint32_t mutant_id) {
  if (handle) handle->core.setDstMutant(mutant_id);
}

}  // extern "C"
