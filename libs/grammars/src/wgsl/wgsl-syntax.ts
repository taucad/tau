/* eslint-disable @typescript-eslint/naming-convention -- style and fold keys are Lezer node names from the grammar. */
import { LanguageSupport } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { defineLanguage } from '#define-language.js';
import { parser } from '#wgsl/wgsl.parser.js';

/** WGSL syntax, as the specification defines it. */
export const wgslLanguage = defineLanguage({
  name: 'wgsl',
  parser,
  styles: {
    'fn struct alias const override var let': t.definitionKeyword,
    'if else switch case default loop for while continuing break continue return discard': t.controlKeyword,
    'import as package super': t.moduleKeyword,
    'enable requires diagnostic const_assert': t.keyword,
    'public private': t.modifier,
    'true false': t.bool,
    Integer: t.integer,
    Float: t.float,
    LineComment: t.lineComment,
    DocComment: t.docComment,
    BlockComment: t.blockComment,
    BuiltinType: t.standard(t.typeName),
    TypeName: t.typeName,
    TypeDefinition: t.definition(t.typeName),
    Namespace: t.namespace,
    VariableName: t.variableName,
    VariableDefinition: t.definition(t.variableName),
    ImportName: t.definition(t.variableName),
    'CallExpression/VariableName': t.function(t.variableName),
    FunctionName: t.function(t.definition(t.variableName)),
    PropertyName: t.propertyName,
    PropertyDefinition: t.definition(t.propertyName),
    // Address spaces and access modes of `var<storage, read_write>`.
    'VariableQualifier/VariableName': t.modifier,
    '@ AttributeName ModuleAttribute': t.annotation,
    'Attribute/const Attribute/diagnostic builtin interpolate': t.annotation,
    ConditionalAttribute: t.processingInstruction,
    'BuiltinValue InterpolationName SeverityName DiagnosticRule ExtensionName': t.constant(t.variableName),
    InvalidName: t.invalid,
    _: t.special(t.variableName),
    '+ - "*" "/" %': t.arithmeticOperator,
    '"!" && ||': t.logicOperator,
    '& | ^ ~ << >>': t.bitwiseOperator,
    '< > <= >= == "!="': t.compareOperator,
    '=': t.definitionOperator,
    '+= -= "*=" "/=" %= &= |= ^= >>= <<= ++ --': t.updateOperator,
    '. ::': t.derefOperator,
    '->': t.punctuation,
    'TemplateStart TemplateEnd': t.angleBracket,
    '( )': t.paren,
    '[ ]': t.squareBracket,
    '{ }': t.brace,
    ', ; :': t.separator,
  },
  delimited: {
    Block: '}',
    StructBody: '}',
    SwitchBody: '}',
    LoopBody: '}',
    ContinuingBlock: '}',
    GlobalBlock: '}',
    ImportCollection: '}',
    ArgList: ')',
    ParamList: ')',
    ForHeader: ')',
  },
  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
    closeBrackets: { brackets: ['(', '[', '{'] },
    indentOnInput: /^\s*[}\])]$/u,
  },
});

/**
 * WESL syntax: WGSL with `import`, `a::b` paths, `public`/`private` and `@if`/`@elif`/`@else`.
 * WESL reads `.wgsl` files as well as `.wesl` ones, so a file with imports may have either extension.
 */
export const weslLanguage = wgslLanguage.configure({ dialect: 'wesl' }, 'wesl');

/** WGSL language support for an editor or a static highlighter. */
export function wgsl(): LanguageSupport {
  return new LanguageSupport(wgslLanguage);
}

/** WESL language support for an editor or a static highlighter. */
export function wesl(): LanguageSupport {
  return new LanguageSupport(weslLanguage);
}
