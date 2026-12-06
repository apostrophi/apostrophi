// The isometric camera: the original's orthographic view down (1, 1, 1). Tango's scene
// view spans its field of view across the view's shorter side, so the monument's
// half-width W fills the shorter side whatever the view's size.

function sceneHalfWidth(chapter) {
  return chapter.portraitHalfWidth || 3.55;
}

function Camera(chapter, width, height) {
  const w = width > 0 ? width : 402;
  const h = height > 0 ? height : 874;
  this.width = w;
  this.height = h;
  this.scale = Math.min(w, h) / (2 * sceneHalfWidth(chapter)); // points per world unit
  this.target = iso(chapter.cameraTarget || [0, 2, 0]);
}

Camera.prototype.project = function (p) {
  const q = iso(p);
  return [
    this.width / 2 + (q.u - this.target.u) * this.scale,
    this.height / 2 - (q.v - this.target.v) * this.scale,
  ];
};
