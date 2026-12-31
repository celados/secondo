#pragma once
#include <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>

/// A 2x display of `width` x `height` points; NULL when macOS refuses it.
/// The display lives until `secondo_display_destroy`, or until this process ends.
void *_Nullable secondo_display_create(uint32_t width, uint32_t height, const char *_Nonnull name);
CGDirectDisplayID secondo_display_id(void *_Nonnull display);
void secondo_display_destroy(void *_Nonnull display);
