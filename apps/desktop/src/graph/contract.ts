/** How the Graph view arranges the same Objects. Changing it never changes the Vault. */
export type GraphGrouping = "overview" | "collections" | "relationships";

/**
 * The view's pose. `yaw` and `pitch` are radians, `zoom` multiplies the size at which the whole
 * Vault fits, and the pan is in CSS pixels away from the centre of the drawing.
 */
export type GraphCamera = {
  yaw: number;
  pitch: number;
  zoom: number;
  panX: number;
  panY: number;
};

/** The pose "Fit all" returns to. Clone it: the canvas writes into the object it is given. */
export const initialCamera: GraphCamera = { yaw: 0, pitch: 0.3, zoom: 1, panX: 0, panY: 0 };

export type GraphAction = "fit" | "in" | "out" | "left" | "right";
