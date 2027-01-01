/** A container added to a running pod for a look from the inside, for images without a shell. */
export const DEBUG_IMAGES = ['busybox:1.37', 'nicolaka/netshoot:latest'] as const;
export const DEBUG_PREFIX = 'swaabie-debug-';
export const DEBUG_HOURS = 4;
/** As an image may be written; nothing else gets into the pod. */
export const IMAGE_NAME = /^[a-zA-Z0-9][\w.\-/:@]{0,500}$/;
