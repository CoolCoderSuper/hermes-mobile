import assert from 'node:assert/strict';
import test from 'node:test';
import { contact, fitDiagram, moveDiagram } from '../src/diagramZoom.ts';

const frame = { width: 300, height: 600 };
const drawing = { width: 300, height: 600 };
const fit = fitDiagram(frame, drawing);
const fingers = (...points) => contact(points.map(([locationX, locationY]) => ({ locationX, locationY })), frame);
const move = (camera, from, to) => moveDiagram(camera, frame, drawing, from, to);

test('pinch keeps the diagram under a moving off-centre midpoint', () => {
  const from = fingers([150, 200], [250, 200]);
  const to = fingers([80, 220], [280, 220]);
  const zoomed = move(fit, from, to);
  assert.deepEqual(zoomed, { scale: 2, x: -70, y: 120 });
  assert.equal(zoomed.x + from.x * zoomed.scale, to.x);
  assert.equal(zoomed.y + from.y * zoomed.scale, to.y);
  assert.deepEqual(move(zoomed, to, from), fit);
});

test('fingers can lift and resume panning without a jump or drifting past an edge', () => {
  const pinch = fingers([50, 300], [250, 300]);
  const one = fingers([250, 300]);
  const zoomed = { scale: 2, x: 0, y: 0 };
  assert.equal(move(zoomed, pinch, one), zoomed);
  assert.deepEqual(move(zoomed, one, fingers([200, 340])), { scale: 2, x: -50, y: 40 });
  assert.deepEqual(move(zoomed, one, fingers([-100, 1000])), { scale: 2, x: -150, y: 300 });
  assert.equal(fingers(), null);
});

test('pinch stays between fit and maximum zoom and handles coincident touches', () => {
  const wide = fingers([0, 300], [300, 300]);
  const small = fingers([149, 300], [151, 300]);
  const same = fingers([150, 300], [150, 300]);
  assert.equal(move(fit, small, wide).scale, 8);
  assert.deepEqual(move(fit, wide, small), fit);
  assert.deepEqual(move(fit, same, wide), fit);
  assert.deepEqual(fitDiagram(frame, { width: 600, height: 200 }), { scale: 0.5, x: 0, y: 0 });
  assert.deepEqual(fitDiagram(frame, { width: 10, height: 10 }), { scale: 2, x: 0, y: 0 });
});
