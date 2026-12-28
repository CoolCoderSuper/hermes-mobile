type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Touch = { locationX: number; locationY: number };
export type Contact = Point & { span: number; count: number };
export type Camera = Point & { scale: number };

// Work in points relative to the centre of the fixed gesture surface.
export function contact(touches: readonly Touch[], frame: Size): Contact | null {
  if (!touches.length) return null;
  const [a, b = a] = touches;
  return {
    x: (a.locationX + b.locationX - frame.width) / 2,
    y: (a.locationY + b.locationY - frame.height) / 2,
    span: Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY),
    count: touches.length,
  };
}

export function fitDiagram(frame: Size, drawing: Size): Camera {
  return { scale: Math.min(frame.width / drawing.width, frame.height / drawing.height, 2), x: 0, y: 0 };
}

export function moveDiagram(camera: Camera, frame: Size, drawing: Size, from: Contact, to: Contact): Camera {
  if (from.count !== to.count || !camera.scale) return camera;
  const ratio = from.span > 0 && to.span > 0 ? to.span / from.span : 1;
  const scale = Math.min(8, Math.max(fitDiagram(frame, drawing).scale, camera.scale * ratio));
  // Keep the diagram point under the old midpoint under the new one, even
  // when both fingers move. Centre axes that fit and clamp pan at the edges.
  function offset(old: number, start: number, end: number, content: number, viewport: number) {
    const bound = Math.max(0, (content * scale - viewport) / 2);
    return Math.max(-bound, Math.min(bound, end + (old - start) * scale / camera.scale));
  }
  return {
    scale,
    x: offset(camera.x, from.x, to.x, drawing.width, frame.width),
    y: offset(camera.y, from.y, to.y, drawing.height, frame.height),
  };
}
