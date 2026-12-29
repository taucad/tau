// A phone of 6.3 inches with a camera bar as wide as itself, in the published sizes of an iPhone 18 Pro. How far the bar
// reaches down is taken from the drawing, which does not say it in numbers.
include <phone.scad>

phone(
  size = [71.85, 150.01, 8.75],
  corner = [[0, 19.43], [0.04, 13.9], [0.92, 8.46], [3.8, 3.8], [8.46, 0.92], [13.9, 0.04], [19.43, 0]],
  edge = [
    [3.79, -4.375], [2.35, -4.35], [0.97, -4.01], [0.17, -2.86], [0, -1.44],
    [0.01, 1.5], [0.15, 2.99], [0.9, 4.24], [1.2, 4.29], [2.61, 4.375],
  ],
  glass = 66.63, screen = [65.9, 144.06, 14], island = [15.66, 6.07, 7.99],
  back = [[4.2, 49.5, 67.65, 145.8], 10],
  // The action button, louder, quieter, and the side button. The camera button is level with the side.
  buttons = [[-1, 34.28, 3.45, 2.66, 0.45], [-1, 48.43, 5.6, 2.66, 0.45], [-1, 62.63, 5.6, 2.66, 0.45], [1, 55.53, 8.85, 2.66, 0.45]],
  plateau = [[3.4, 3.4, 68.45, 47.9], [4.9, 4.9, 66.95, 43], 16.5, 11, 2.78],
  lenses = [[14.37, 14.37, 16.58, 4.89], [14.37, 33.61, 16.58, 4.89], [32.49, 23.99, 16.58, 4.89]],
  spots = [[58.03, 13.82, 6.9, 2.78], [58.03, 34.16, 6.9, 2.78]],
  port = [9, 3.14]
);
