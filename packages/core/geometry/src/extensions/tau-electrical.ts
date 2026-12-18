/* eslint-disable @typescript-eslint/naming-convention -- glTF-Transform requires static EXTENSION_NAME. */
import { Extension, ExtensionProperty, PropertyType, RefMap } from '@gltf-transform/core';
import type { IProperty, Node, Nullable, ReaderContext, WriterContext, mat4 } from '@gltf-transform/core';

import { tauElectricalExtension } from '@taucad/runtime/types';
import { isJsonObject } from '#extensions/json.js';

/**
 * One board's frame: the node it is bound to, and the column-major matrix from board millimetres to that node's local
 * space. `board` is the board's id in the electrical document.
 *
 * @public
 */
export type TauElectricalBinding = { readonly board: string; readonly node: Node; readonly matrix: mat4 };

type TauElectricalRootState = {
  payload: Uint8Array<ArrayBuffer>;
  matrices: Record<string, mat4>;
  boardNodes: RefMap<Node>;
} & IProperty;

/**
 * Root-level `TAU_electrical` property: the payload bytes exactly as read or set, and the board bindings as node
 * references, so glTF-Transform remaps their indices on write and drops a binding whose node is removed.
 *
 * @public
 */
export class TauElectricalRoot extends ExtensionProperty<TauElectricalRootState> {
  public static override readonly EXTENSION_NAME = tauElectricalExtension;
  declare public extensionName: typeof tauElectricalExtension;
  declare public propertyType: 'TauElectricalRoot';
  declare public parentTypes: [PropertyType.ROOT];

  /**
   * Return the payload bytes, unchanged since they were read or set.
   *
   * @returns The canonical serialization of the electrical document.
   * @public
   */
  public getPayload(): Uint8Array<ArrayBuffer> {
    return this.get('payload');
  }

  /**
   * Store the payload bytes; they are written as one bufferView, byte for byte.
   *
   * @param payload - The canonical serialization of the electrical document.
   * @returns This property.
   * @public
   */
  public setPayload(payload: Uint8Array<ArrayBuffer>): this {
    return this.set('payload', payload);
  }

  /**
   * List the board bindings whose node is still in the document.
   *
   * @returns One binding per bound board.
   * @public
   */
  public listBindings(): TauElectricalBinding[] {
    return Object.entries(this.get('matrices')).flatMap(([board, matrix]) => {
      const node = this.getRefMap('boardNodes', board);
      return node ? [{ board, node, matrix }] : [];
    });
  }

  /**
   * Replace every board binding.
   *
   * @param bindings - One binding per board.
   * @returns This property.
   * @public
   */
  public setBindings(bindings: readonly TauElectricalBinding[]): this {
    for (const board of this.listRefMapKeys('boardNodes')) {
      this.setRefMap('boardNodes', board, null);
    }
    for (const { board, node } of bindings) {
      this.setRefMap('boardNodes', board, node);
    }
    return this.set('matrices', Object.fromEntries(bindings.map(({ board, matrix }) => [board, [...matrix] as mat4])));
  }

  /**
   * Whether every board with a matrix is still bound to a node of the document.
   *
   * @returns `false` when a bound node was removed, so the binding cannot be written.
   * @public
   */
  public isBound(): boolean {
    return Object.keys(this.get('matrices')).every((board) => this.getRefMap('boardNodes', board) !== null);
  }

  protected override init(): void {
    this.extensionName = tauElectricalExtension;
    this.propertyType = 'TauElectricalRoot';
    this.parentTypes = [PropertyType.ROOT];
  }

  protected override getDefaults(): Nullable<TauElectricalRootState> {
    return Object.assign(super.getDefaults() as IProperty, {
      payload: new Uint8Array(0),
      matrices: {},
      boardNodes: new RefMap<Node>(),
    });
  }
}

const isMatrix = (value: unknown): value is mat4 =>
  Array.isArray(value) &&
  value.length === 16 &&
  value.every((item) => typeof item === 'number' && Number.isFinite(item));

/**
 * The glTF-Transform extension preserving Tau's `TAU_electrical`: a root extension whose payload sits in a bufferView
 * and whose board bindings name nodes. It never parses the payload; `@taucad/electrical` admits it. A document whose
 * bindings lost a node is written without the extension rather than with a binding that points elsewhere.
 *
 * @public
 */
export class TauElectrical extends Extension {
  public static override readonly EXTENSION_NAME = tauElectricalExtension;
  public override readonly extensionName = tauElectricalExtension;
  public override readonly prewriteTypes = [PropertyType.BUFFER];

  /**
   * Create a root `TAU_electrical` property.
   *
   * @returns An empty property, to be set on the document root.
   * @public
   */
  public createRoot(): TauElectricalRoot {
    return new TauElectricalRoot(this.document.getGraph());
  }

  /**
   * Read the payload bufferView and the board bindings. A definition is read whole or not at all: when its payload is
   * missing, its `boards` is not an object, or any binding names no node of the document or has a matrix that is not
   * 16 finite numbers, the extension is dropped with a logged warning, so no board is ever left silently unbound (I6).
   *
   * @param context - The reader context.
   * @returns This extension.
   */
  public override read(context: ReaderContext): this {
    const definition = context.jsonDoc.json.extensions?.[tauElectricalExtension];
    if (definition === undefined) {
      return this;
    }
    const drop = (reason: string): this => {
      this.document.getLogger().warn(`${tauElectricalExtension}: ${reason}; the extension was dropped.`);
      return this;
    };
    if (!isJsonObject(definition) || typeof definition['payloadBufferView'] !== 'number') {
      return drop('the definition has no payload bufferView');
    }
    const bytes = context.bufferViews[definition['payloadBufferView']];
    if (!bytes) {
      return drop(`bufferView ${String(definition['payloadBufferView'])} does not exist`);
    }
    const { boards } = definition;
    if (!isJsonObject(boards)) {
      return drop('the definition has no boards object');
    }
    const bindings: TauElectricalBinding[] = [];
    for (const [board, binding] of Object.entries(boards)) {
      const node =
        isJsonObject(binding) && typeof binding['node'] === 'number' ? context.nodes[binding['node']] : undefined;
      if (!node || !isJsonObject(binding) || !isMatrix(binding['matrix'])) {
        return drop(`the binding of ${board} names no node of the document or has no 16-number matrix`);
      }
      bindings.push({ board, node, matrix: binding['matrix'] });
    }
    const root = this.createRoot().setPayload(new Uint8Array(bytes)).setBindings(bindings);
    this.document.getRoot().setExtension(tauElectricalExtension, root);
    return this;
  }

  /**
   * Queue the payload bytes as their own bufferView.
   *
   * @param context - The writer context.
   * @param propertyType - The property type being prepared.
   * @returns This extension.
   */
  public override prewrite(context: WriterContext, propertyType: PropertyType): this {
    const root = this.writableRoot();
    if (propertyType !== PropertyType.BUFFER || !root) {
      return this;
    }
    const buffer = this.document.getRoot().listBuffers()[0] ?? this.document.createBuffer();
    if (!context.otherBufferViews.has(buffer)) {
      context.otherBufferViews.set(buffer, []);
    }
    context.otherBufferViews.get(buffer)!.push(root.getPayload());
    return this;
  }

  /**
   * Write the extension definition with the node indices of this write, or undeclare it when there is nothing whole to
   * write.
   *
   * @param context - The writer context.
   * @returns This extension.
   */
  public override write(context: WriterContext): this {
    const root = this.writableRoot();
    if (!root) {
      // Nothing whole to write: do not declare an extension the file does not carry.
      context.jsonDoc.json.extensionsUsed = context.jsonDoc.json.extensionsUsed?.filter(
        (name) => name !== tauElectricalExtension,
      );
      return this;
    }
    // `prewrite` queued these exact bytes, because `writableRoot` answers the same within one write.
    const payloadBufferView = context.otherBufferViewsIndexMap.get(root.getPayload())!;
    context.jsonDoc.json.extensions ??= {};
    context.jsonDoc.json.extensions[tauElectricalExtension] = {
      schemaVersion: 1,
      encoding: 'application/json',
      payloadBufferView,
      boards: Object.fromEntries(
        root
          .listBindings()
          .map(({ board, node, matrix }) => [board, { node: context.nodeIndexMap.get(node)!, matrix: [...matrix] }]),
      ),
    };
    return this;
  }

  /**
   * The root property when it can be written whole: it has payload bytes and no binding lost its node.
   *
   * @returns The property, or `undefined` when there is nothing to write.
   */
  private writableRoot(): TauElectricalRoot | undefined {
    const root = this.document.getRoot().getExtension<TauElectricalRoot>(tauElectricalExtension);
    return root && root.getPayload().byteLength > 0 && root.isBound() ? root : undefined;
  }
}
