/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/**
 * Revisions policy Rule 1 bans checkout, lease, backend, worktree, ref and HEAD as product
 * vocabulary.
 *
 * The History, Versions and Branch Graph blueprint (C8, M4) adds remote, head in any case, line,
 * linked and host: a toast says GitHub, branch, or "Git host", never the model underneath.
 * "Git host" is the one product phrase that keeps "host" (copy table, Backup).
 *
 * The always-on sync charter retired a second list (W14): the detached checkout's words
 * (`detached`, `Return to latest`, `Viewing Rev N`, `viewing an older revision`), the four
 * phrasings `Needs your decision` replaced (`Needs resolution`, `Changes need review`), raw
 * `conflicts/…` and `sync/<remote>` line names, raw actor ids (`user_…`, `anon:`, a bare
 * `agent`) and the op log's `ops`.
 *
 * UX policy Rule 13 names the cloud as a thing, not a product: product copy says "the cloud" and
 * "Cloud link", never "Tau Cloud" (cloud and account naming blueprint, N2).
 *
 * Agent prose policy rule 9 adds a second list for the chat's activity labels: the line shown while
 * a turn runs, and the group and fold lines built from the same words, say what is happening to the
 * person's part ("Building your model", "Checking the part") and never which tool family runs
 * ("Editing files", "Running tests"). It applies only in the modules that author those labels.
 */
const BANNED_PATTERNS = [
  /\b(?:checkouts?|lease[sd]?|backends?|worktrees?|refs?)\b/iu,
  /\bheads?\b/iu,
  /\bremotes?\b/iu,
  /\blines?\b/iu,
  /\blinked\b/iu,
  /\b(?<!git )hosts?\b/iu,
  /\bdetached\b/iu,
  /\breturn to latest\b/iu,
  /\bviewing (?:rev \d+|an older revision)/iu,
  /\bneeds resolution\b/iu,
  /\bchanges need review\b/iu,
  /\b(?:conflicts|sync)\/[\w.-]+/u,
  /\buser_\w+/u,
  /\banon:/u,
  /\bops\b/iu,
  /\bTau Cloud\b/u,
];

/** Tool-family words an activity label never uses (agent prose policy rule 9). */
const ACTIVITY_LABEL_PATTERNS = [
  /\b(?:tools?|files?|tests?|commands?|skills?|kernels?|screenshots?|images?)\b/iu,
  /\brender(?:s|ed|ing)?\b/iu,
];

/** The modules that author the activity labels, by their path under the chat UI library. */
const ACTIVITY_LABEL_MODULES = /(?:^|\/)chat-ui\/src\/utils\/(?:assistant-message-activity|chat-activity-cue)\.ts$/u;

/** Property names inside a toast options object that a person reads. */
const COPY_PROPERTIES = new Set(['title', 'description']);

const bannedWord = (text) => {
  /* A raw actor id `agent` is the whole string; "Tau agent" and "agent turn" are product words. */
  if (text.trim() === 'agent') {
    return 'agent';
  }
  for (const pattern of BANNED_PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) {
      return match[0];
    }
  }
  return undefined;
};

const toolFamilyWord = (text) => {
  for (const pattern of ACTIVITY_LABEL_PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) {
      return match[0];
    }
  }
  return undefined;
};

/**
 * Literals that are code positions rather than copy: import sources, object keys, TS literal types,
 * comparisons and switch cases (`part.type === 'dynamic-tool'`, `case 'active':`).
 */
const isCodePosition = (node) => {
  const { parent } = node;
  if (parent === undefined || parent === null) {
    return false;
  }
  if (
    parent.type === 'BinaryExpression' ||
    parent.type === 'SwitchCase' ||
    parent.type === 'ImportDeclaration' ||
    parent.type === 'ExportNamedDeclaration' ||
    parent.type === 'ExportAllDeclaration' ||
    parent.type === 'ImportExpression' ||
    parent.type === 'TSLiteralType' ||
    parent.type === 'TSExternalModuleReference'
  ) {
    return true;
  }
  return (
    (parent.type === 'Property' || parent.type === 'PropertyDefinition') && parent.key === node && !parent.computed
  );
};

/** `toast.error(…)` and the bare `toast(…)` the repo also uses. */
const isToastCall = (node) =>
  (node.callee.type === 'Identifier' && node.callee.name === 'toast') ||
  (node.callee.type === 'MemberExpression' &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'toast');

const propertyName = (node) => {
  if (node.key.type === 'Identifier' && !node.computed) {
    return node.key.name;
  }
  return node.key.type === 'Literal' && typeof node.key.value === 'string' ? node.key.value : undefined;
};

/** @type {RuleModule} */
export const noEngineeringVocabularyInCopyRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Flag revisions-policy Rule 1 engineering vocabulary in user-facing toast copy, and tool-family words in the chat activity labels (agent prose policy rule 9).',
    },
    messages: {
      activityLabel:
        '"{{word}}" names a tool family. Agent prose policy rule 9: an activity label says what is happening to the person’s part ("Building your model", "Checking the part", "Looking at your project"), never which tool runs ("Editing files", "Running tests", "Loading tools").',
      violation:
        '"{{word}}" is engineering vocabulary. Revisions policy Rule 1 bans checkout, lease, backend, worktree, ref, head, remote, line, linked and host in product copy, and the always-on sync charter retired detached, Return to latest, Viewing Rev N, Needs resolution, Changes need review, raw line names, actor ids and ops; UX policy Rule 13 retired "Tau Cloud" in product copy — say History, Branch, Current, Restore, Switch, Merge, Close, Back up, GitHub, Git host, the cloud or Needs your decision instead.',
    },
    schema: [],
  },
  create(context) {
    /*
     * Only literal copy authored at the toast call site is checkable here; a message that arrives
     * as a variable is a refusal `code` phrased by the page's code → copy table (P4), not a string
     * this rule can trace.
     */
    const checkCopy = (node) => {
      /** One report per authored string: the first banned word is enough to send it back. */
      let text;
      if (node.type === 'Literal' && typeof node.value === 'string') {
        text = node.value;
      } else if (node.type === 'TemplateLiteral') {
        text = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' ');
      } else {
        return;
      }
      const word = bannedWord(text);
      if (word !== undefined) {
        context.report({ node, messageId: 'violation', data: { word } });
      }
    };

    const toastCopy = {
      CallExpression(node) {
        if (!isToastCall(node)) {
          return;
        }
        for (const argument of node.arguments) {
          if (argument.type === 'ObjectExpression') {
            for (const property of argument.properties) {
              if (property.type === 'Property' && COPY_PROPERTIES.has(propertyName(property))) {
                checkCopy(property.value);
              }
            }
            continue;
          }
          checkCopy(argument);
        }
      },
    };
    if (!ACTIVITY_LABEL_MODULES.test(context.filename.split('\\').join('/'))) {
      return toastCopy;
    }

    /*
     * In a label module every authored sentence is a label or part of one. A string with no space
     * is a key, a tool name or a state (`'tool-read_file'`, `'input-available'`), not a sentence.
     */
    const checkLabel = (node, text) => {
      const word = toolFamilyWord(text);
      if (word !== undefined) {
        context.report({ node, messageId: 'activityLabel', data: { word } });
      }
    };
    return {
      ...toastCopy,
      Literal(node) {
        if (typeof node.value === 'string' && /\s/u.test(node.value) && !isCodePosition(node)) {
          checkLabel(node, node.value);
        }
      },
      TemplateLiteral(node) {
        checkLabel(node, node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' '));
      },
    };
  },
};
