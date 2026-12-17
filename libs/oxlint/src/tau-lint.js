/**
 * Custom oxlint JS plugin: tau-lint
 *
 * Aggregates all tau-lint rules into a single plugin export.
 * Each rule lives in its own file under `./rules/`.
 *
 * @typedef {import('eslint').ESLint.Plugin} Plugin
 */

import { noAbusiveEslintDisableRule } from './rules/no-abusive-eslint-disable.js';
import { noLiteralConstAssertionRule } from './rules/no-literal-const-assertion.js';
import { requireDisableDescriptionRule } from './rules/require-disable-description.js';
import { requireIgnoreDescriptionRule } from './rules/require-ignore-description.js';
import { validateJsdocCodeblocksRule } from './rules/validate-jsdoc-codeblocks.js';
import { requirePublicExportJsdocRule } from './rules/require-public-export-jsdoc.js';
import { noConsecutiveJsdocBlankLinesRule } from './rules/no-consecutive-jsdoc-blank-lines.js';
import { validateMdxCodeblocksRule } from './rules/validate-mdx-codeblocks.js';
import { validateMdxLinksRule } from './rules/validate-mdx-links.js';
import { validateMdxExternalLinksRule } from './rules/validate-mdx-external-links.js';
import { noDeclareInMdxCodeblockRule } from './rules/no-declare-in-mdx-codeblock.js';
import { noUselessCatchUnknownRule } from './rules/no-useless-catch-unknown.js';
import { noHardcodedColorRule } from './rules/no-hardcoded-color.js';
import { noTimeUnitSuffixRule } from './rules/no-time-unit-suffix.js';
import { noBareTimeIdentifierRule } from './rules/no-bare-time-identifier.js';
import { noAsyncIifeRule } from './rules/no-async-iife.js';
import { noBareRandomUuidRule } from './rules/no-bare-random-uuid.js';
import { noDirectIndexeddbRule } from './rules/no-direct-indexeddb.js';
import { noBodyPortalRule } from './rules/no-body-portal.js';
import { noCloudImportOutsideLoaderRule } from './rules/no-cloud-import-outside-loader.js';
import { codeLoadingOwnerRule } from './rules/code-loading-owner.js';
import { noBareRpcErrorCodeRule } from './rules/no-bare-rpc-error-code.js';
import { noHandrolledFanoutRule } from './rules/no-handrolled-fanout.js';
import { noAwaitedMutationInLoopRule } from './rules/no-awaited-mutation-in-loop.js';
import { noSceneOverrideMaterialRule } from './rules/no-scene-override-material.js';
import { staticImportMetaUrlRule } from './rules/static-import-meta-url.js';
import { requireUsingOnDisposableRule } from './rules/require-using-on-disposable.js';
import { noImplInIndexRule } from './rules/no-impl-in-index.js';
import { noTestBridgeRedeclarationRule } from './rules/no-test-bridge-redeclaration.js';
import { pluginCapabilityFilenameRule } from './rules/plugin-capability-filename.js';
import { noAuthoredPointerCursorRule } from './rules/no-authored-pointer-cursor.js';
import { noIdentitySelectorRule } from './rules/no-identity-selector.js';
import { noInlineActorSelectorRule } from './rules/no-inline-actor-selector.js';
import { noEngineeringVocabularyInCopyRule } from './rules/no-engineering-vocabulary-in-copy.js';
import { noSystemicChatCopyRule } from './rules/no-systemic-chat-copy.js';
import { noSaveRevisionInCopyRule } from './rules/no-save-revision-in-copy.js';
import { noAuthInstanceOutsideApiAuthRule } from './rules/no-auth-instance-outside-api-auth.js';
import { noPostgresClientOutsideApiDatabaseRule } from './rules/no-postgres-client-outside-api-database.js';
import { noStaticHeavyImportRule } from './rules/no-static-heavy-import.js';
import { xstateContractRule } from './rules/xstate-contract.js';
import { xstateOwnerMachineRule } from './rules/xstate-owner-machine.js';
import { noAsciiEllipsisRule } from './rules/no-ascii-ellipsis.js';
import { requireAccessibleNameRule } from './rules/require-accessible-name.js';
import { noLabelReplacingLoaderRule } from './rules/no-label-replacing-loader.js';
import { noArbitraryPixelSizeRule } from './rules/no-arbitrary-pixel-size.js';
import { noAccentHoverRule } from './rules/no-accent-hover.js';
import { noRawTextLinkRule } from './rules/no-raw-text-link.js';
import { noButtonGlyphSizeRule } from './rules/no-button-glyph-size.js';
import { noButtonSizeOverrideRule } from './rules/no-button-size-override.js';
import { noAdhocChipRule } from './rules/no-adhoc-chip.js';
import { noDrawerCustomHeightRule } from './rules/no-drawer-custom-height.js';
import { noHoverOnlyRevealRule } from './rules/no-hover-only-reveal.js';
import { noLocalHitAreaRule } from './rules/no-local-hit-area.js';
import { noPhoneControlHeightRule } from './rules/no-phone-control-height.js';
import { noRawTextSizeInDensityRule } from './rules/no-raw-text-size-in-density.js';
import { noOpenStateDataAttributeRule } from './rules/no-open-state-data-attribute.js';
import { noRawTextFieldRule } from './rules/no-raw-text-field.js';
import { noRawUiElementRule } from './rules/no-raw-ui-element.js';
import { noTrivialButtonBaseRule } from './rules/no-trivial-button-base.js';
import { requireCoarsePointerFieldTextRule } from './rules/require-coarse-pointer-field-text.js';
import { noRawHeadingTypeRule } from './rules/no-raw-heading-type.js';
import { noRawSetFromCameraRule } from './rules/no-raw-set-from-camera.js';
import { noRaisedOverlayLayerRule } from './rules/no-raised-overlay-layer.js';
import { noPluginDefaultExportRule } from './rules/no-plugin-default-export.js';
import { noPluginDefaultImportRule } from './rules/no-plugin-default-import.js';
import { requirePluginPackageBindingRule } from './rules/require-plugin-package-binding.js';
import { noKernelTypeAssertionRule } from './rules/no-kernel-type-assertion.js';
import { noPinnedTestOrderRule } from './rules/no-pinned-test-order.js';
import { brandedIdFieldRule } from './rules/branded-id-field.js';
import { brandedIdSignatureRule } from './rules/branded-id-signature.js';
import { projectIdSignatureRule } from './rules/project-id-signature.js';
import { cloudUrlViaBuilderRule } from './rules/cloud-url-via-builder.js';
import { projectIdParseOwnerRule } from './rules/project-id-parse-owner.js';
import { idDeclarationRule } from './rules/id-declaration.js';
import { noStyleCustomPropertyWriteRule } from './rules/no-style-custom-property-write.js';
import { noNonSubjectHasRule } from './rules/no-non-subject-has.js';

/** @type {Plugin} */
const plugin = {
  meta: {
    name: 'tau-lint',
    version: '1.48.0',
  },
  rules: {
    'no-abusive-eslint-disable': noAbusiveEslintDisableRule,
    'require-disable-description': requireDisableDescriptionRule,
    'require-ignore-description': requireIgnoreDescriptionRule,
    'no-literal-const-assertion': noLiteralConstAssertionRule,
    'no-useless-catch-unknown': noUselessCatchUnknownRule,
    'validate-jsdoc-codeblocks': validateJsdocCodeblocksRule,
    'require-public-export-jsdoc': requirePublicExportJsdocRule,
    'no-consecutive-jsdoc-blank-lines': noConsecutiveJsdocBlankLinesRule,
    'validate-mdx-codeblocks': validateMdxCodeblocksRule,
    'validate-mdx-links': validateMdxLinksRule,
    'validate-mdx-external-links': validateMdxExternalLinksRule,
    'no-declare-in-mdx-codeblock': noDeclareInMdxCodeblockRule,
    'no-hardcoded-color': noHardcodedColorRule,
    'no-time-unit-suffix': noTimeUnitSuffixRule,
    'no-bare-time-identifier': noBareTimeIdentifierRule,
    'no-async-iife': noAsyncIifeRule,
    'no-bare-random-uuid': noBareRandomUuidRule,
    'no-direct-indexeddb': noDirectIndexeddbRule,
    'no-body-portal': noBodyPortalRule,
    'no-cloud-import-outside-loader': noCloudImportOutsideLoaderRule,
    'code-loading-owner': codeLoadingOwnerRule,
    'no-bare-rpc-error-code': noBareRpcErrorCodeRule,
    'no-handrolled-fanout': noHandrolledFanoutRule,
    'no-awaited-mutation-in-loop': noAwaitedMutationInLoopRule,
    'no-scene-override-material': noSceneOverrideMaterialRule,
    'static-import-meta-url': staticImportMetaUrlRule,
    'require-using-on-disposable': requireUsingOnDisposableRule,
    'no-impl-in-index': noImplInIndexRule,
    'no-test-bridge-redeclaration': noTestBridgeRedeclarationRule,
    'plugin-capability-filename': pluginCapabilityFilenameRule,
    'no-authored-pointer-cursor': noAuthoredPointerCursorRule,
    'no-identity-selector': noIdentitySelectorRule,
    'no-inline-actor-selector': noInlineActorSelectorRule,
    'no-engineering-vocabulary-in-copy': noEngineeringVocabularyInCopyRule,
    'no-systemic-chat-copy': noSystemicChatCopyRule,
    'no-save-revision-in-copy': noSaveRevisionInCopyRule,
    'no-auth-instance-outside-api-auth': noAuthInstanceOutsideApiAuthRule,
    'no-postgres-client-outside-api-database': noPostgresClientOutsideApiDatabaseRule,
    'no-static-heavy-import': noStaticHeavyImportRule,
    'xstate-contract': xstateContractRule,
    'xstate-owner-machine': xstateOwnerMachineRule,
    'no-ascii-ellipsis': noAsciiEllipsisRule,
    'require-accessible-name': requireAccessibleNameRule,
    'no-label-replacing-loader': noLabelReplacingLoaderRule,
    'no-arbitrary-pixel-size': noArbitraryPixelSizeRule,
    'no-accent-hover': noAccentHoverRule,
    'no-raw-text-link': noRawTextLinkRule,
    'no-button-glyph-size': noButtonGlyphSizeRule,
    'no-button-size-override': noButtonSizeOverrideRule,
    'no-adhoc-chip': noAdhocChipRule,
    'no-drawer-custom-height': noDrawerCustomHeightRule,
    'no-hover-only-reveal': noHoverOnlyRevealRule,
    'no-local-hit-area': noLocalHitAreaRule,
    'no-phone-control-height': noPhoneControlHeightRule,
    'no-raw-text-size-in-density': noRawTextSizeInDensityRule,
    'no-open-state-data-attribute': noOpenStateDataAttributeRule,
    'require-coarse-pointer-field-text': requireCoarsePointerFieldTextRule,
    'no-raw-text-field': noRawTextFieldRule,
    'no-raw-ui-element': noRawUiElementRule,
    'no-trivial-button-base': noTrivialButtonBaseRule,
    'no-raw-heading-type': noRawHeadingTypeRule,
    'no-raw-set-from-camera': noRawSetFromCameraRule,
    'no-raised-overlay-layer': noRaisedOverlayLayerRule,
    'no-plugin-default-export': noPluginDefaultExportRule,
    'no-plugin-default-import': noPluginDefaultImportRule,
    'require-plugin-package-binding': requirePluginPackageBindingRule,
    'no-kernel-type-assertion': noKernelTypeAssertionRule,
    'no-pinned-test-order': noPinnedTestOrderRule,
    'branded-id-field': brandedIdFieldRule,
    'branded-id-signature': brandedIdSignatureRule,
    'project-id-signature': projectIdSignatureRule,
    'cloud-url-via-builder': cloudUrlViaBuilderRule,
    'project-id-parse-owner': projectIdParseOwnerRule,
    'id-declaration': idDeclarationRule,
    'no-style-custom-property-write': noStyleCustomPropertyWriteRule,
    'no-non-subject-has': noNonSubjectHasRule,
  },
};

/** @public */
export default plugin;
