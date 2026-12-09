/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/**
 * The one module allowed to call Three's `Raycaster.setFromCamera`: the helper that corrects its orthographic origin.
 * Matched as a posix path suffix so it works from any lint cwd.
 */
const HELPER_SUFFIX = 'packages/viewer/src/graphics/three/utils/raycaster-from-camera.ts';

/**
 * Three r184 starts an orthographic `setFromCamera` ray at NDC z `(near + far) / (near - far)`, the camera plane only
 * under WebGL's depth range. Under WebGPU's reversed depth that origin lands beyond the scene, so every pick, plane
 * intersection or cursor ray in orthographic view silently misses (zoom to cursor zoomed to the centre, orbit about
 * the cursor lost its pivot). `setRaycasterFromCamera` moves the origin back onto the camera plane in both
 * conventions, so it is the only way a viewer ray is cast.
 *
 * @type {RuleModule}
 */
export const noRawSetFromCameraRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Cast camera rays through setRaycasterFromCamera, which is correct under WebGPU reversed depth.',
    },
    messages: {
      violation:
        "Call `setRaycasterFromCamera(raycaster, coords, camera)` from '#graphics/three/utils/raycaster-from-camera.js' instead of `.setFromCamera`: Three's orthographic ray starts beyond the scene under WebGPU reversed depth and misses everything.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    // Tests may cast Three's own ray: to reproduce the miss, or as the reference a helper is compared against.
    if (filename.endsWith(HELPER_SUFFIX) || /\.test\.[cm]?[jt]sx?$/.test(filename)) {
      return {};
    }
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'setFromCamera'
        ) {
          context.report({ node, messageId: 'violation' });
        }
      },
    };
  },
};
