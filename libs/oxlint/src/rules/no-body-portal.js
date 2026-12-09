/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('estree').Node} Node
 */

/**
 * Whether a node is `document.body` (also through `globalThis.document` or `window.document`).
 * @param {Node | undefined} node
 * @returns {boolean}
 */
function isDocumentBody(node) {
  if (node?.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') {
    return false;
  }
  if (node.property.name !== 'body') {
    return false;
  }
  const { object } = node;
  if (object.type === 'Identifier') {
    return object.name === 'document';
  }
  return (
    object.type === 'MemberExpression' &&
    !object.computed &&
    object.property.type === 'Identifier' &&
    object.property.name === 'document' &&
    object.object.type === 'Identifier' &&
    (object.object.name === 'globalThis' || object.object.name === 'window')
  );
}

/**
 * Whether a call is `createPortal(…)` or `ReactDOM.createPortal(…)`.
 * @param {import('estree').CallExpression} node
 * @returns {boolean}
 */
function isCreatePortal(node) {
  const { callee } = node;
  if (callee.type === 'Identifier') {
    return callee.name === 'createPortal';
  }
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'createPortal'
  );
}

/**
 * Overlays at one z-index stack by the order they mount. The overlay root is where every `@taucad/ui` overlay mounts,
 * so an overlay portalled straight into `<body>` lands after it and covers anything opened from it (the phone search
 * sheet opened behind the sidebar). A portal must target the overlay root: render `OverlayPortal` from
 * `@taucad/ui/components/overlay-root`, or pass a computed container that falls back to `<body>`.
 *
 * @type {RuleModule}
 */
export const noBodyPortalRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Portal overlays into the overlay root, never straight into document.body.',
    },
    messages: {
      bodyPortal:
        'Do not portal into document.body: it mounts after the overlay root and covers overlays opened from this one. Render `OverlayPortal` from `@taucad/ui/components/overlay-root` instead.',
    },
    schema: [],
  },
  create(context) {
    // Test harnesses portal into <body> on purpose to simulate a third-party overlay; only product code must use the root.
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(context.filename)) {
      return {};
    }
    return {
      CallExpression(node) {
        if (isCreatePortal(node) && isDocumentBody(node.arguments[1])) {
          context.report({ node: node.arguments[1], messageId: 'bodyPortal' });
        }
      },
    };
  },
};
