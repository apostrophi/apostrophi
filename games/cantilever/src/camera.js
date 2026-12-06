// The isometric camera: the original's orthographic view down (1, 1, 1), fitted to the
// view's size the same way (a phone in portrait keeps the monument's width on screen).

function Camera(chapter, width, height) {
  const w = width > 0 ? width : 402;
  const h = height > 0 ? height : 874;
  const aspect = w / Math.max(1, h);
  let half = chapter.cameraHalfHeight || 4.8;
  const halfWidth = chapter.portraitHalfWidth || 3.55;
  if (aspect < 1)
    half = Math.max(half * 1.05, halfWidth / Math.max(0.42, aspect));
  this.width = w;
  this.height = h;
  this.scale = h / (2 * half); // points per world unit
  this.target = iso(chapter.cameraTarget || [0, 2, 0]);
}

Camera.prototype.project = function (p) {
  const q = iso(p);
  return [
    this.width / 2 + (q.u - this.target.u) * this.scale,
    this.height / 2 - (q.v - this.target.v) * this.scale,
  ];
};

// Depth for painting back to front: larger is nearer the eye.
// oxlint-disable-next-line no-unused-vars -- used by view.js, which is joined after this file.
function depthOf(p) {
  return p[0] + p[1] + p[2];
}
