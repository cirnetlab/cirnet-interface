/** Commands the workbench chrome needs from a mounted viewport. */
export interface WorkbenchViewport {
  readonly hasContent: boolean
  fit(): void
  zoomIn(): void
  zoomOut(): void
  focus(): void
}

export const ZOOM_MIN = 50
export const ZOOM_MAX = 1000
export const ZOOM_DEFAULT = 100
export const ZOOM_STEP = 10
export const CAMERA_NEAR = .005
export const CAMERA_MIN_NEAR = .00001
export const CAMERA_FAR = 150
export const MIN_ZOOM_REFERENCE_DISTANCE = CAMERA_MIN_NEAR * 4 * ZOOM_MAX / ZOOM_DEFAULT
// Navigation standoff is independent of scene-adaptive rendering clips.
export const navigationClearanceForDistance = (distance: number) => Math.min(.005, Math.max(CAMERA_MIN_NEAR, distance * .01))
export const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))

// The canvas fallback in workbench-light.css uses the same neutral scene surface.
export const WORKBENCH_SCENE_BACKGROUND = '#586575'
