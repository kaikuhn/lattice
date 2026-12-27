/**
 * Nodes of the tiling tree.
 *
 * Every branch of a `Fork` holds a `Node`, which is one of:
 * - a fork: a nested split, looked up in `Forest.forks`,
 * - a window: a single tiled window,
 * - a stack: several windows sharing one area, shown with tabs. Its `idx`
 *   points into `Forest.stacks`, where the tab widgets live.
 *
 * The `stack_*` functions keep a stack node's entity list and its `Stack`
 * widget in sync.
 */

import * as Ecs from '../core/ecs.js';

import type { Forest } from './forest.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import type { Rectangle } from '../utils/rectangle.js';
import type { Stack } from './stack.js';
import { TAB_HEIGHT } from './stack.js';
import { ShellWindow } from '../window/window.js';

/** The three kinds of tree nodes; the numbers match the `kind` field of `NodeADT`. */
export enum NodeKind {
    FORK = 1,
    WINDOW = 2,
    STACK = 3,
}

/** Fetch the string representation of this value */
function node_variant_as_string(value: NodeKind): string {
    return value == NodeKind.FORK ? 'NodeVariant::Fork' : 'NodeVariant::Window';
}

/** Identifies this node as a fork */
export interface NodeFork {
    kind: 1;
    entity: Entity;
}

/** Identifies this node as a window */
export interface NodeWindow {
    kind: 2;
    entity: Entity;
}

/**
 * Identifies this node as a stack of windows that share one area.
 * `entities` is in tab order; `rect` is the window area below the tab bar.
 */
export interface NodeStack {
    kind: 3;
    idx: number;
    entities: Array<Entity>;
    rect: Rectangle | null;
}

/** Removes the window at `idx` from both the node and the tab widget. */
function stack_detach(node: NodeStack, stack: Stack, idx: number) {
    node.entities.splice(idx, 1);
    stack.remove_by_pos(idx);
}

/** Position of `entity` in the stack, or `null` if it is not in it. */
export function stack_find(node: NodeStack, entity: Entity): null | number {
    let idx = 0;
    while (idx < node.entities.length) {
        if (Ecs.entity_eq(entity, node.entities[idx])) {
            return idx;
        }
        idx += 1;
    }

    return null;
}

/** Moves a window one tab to the left. At the first tab it is detached from the stack instead; returns `false` in that case. */
export function stack_move_left(ext: Ext, forest: Forest, node: NodeStack, entity: Entity): boolean {
    const stack = forest.stacks.get(node.idx);
    if (!stack) return false;

    let idx = 0;
    for (const cmp of node.entities) {
        if (Ecs.entity_eq(cmp, entity)) {
            if (idx === 0) {
                // Remove the window from the stack
                stack_detach(node, stack, 0);
                return false;
            } else {
                // Swap tabs in the stack
                stack_swap(node, idx - 1, idx);
                stack.active_id -= 1;
                ext.auto_tiler?.update_stack(ext, node);
                return true;
            }
        }

        idx += 1;
    }

    return false;
}

/** Moves a window one tab to the right. At the last tab it is detached from the stack instead; returns `false` in that case. */
export function stack_move_right(ext: Ext, forest: Forest, node: NodeStack, entity: Entity): boolean {
    const stack = forest.stacks.get(node.idx);
    if (!stack) return false;

    let moved = false;
    let idx = 0;
    const max = node.entities.length - 1;
    for (const cmp of node.entities) {
        if (Ecs.entity_eq(cmp, entity)) {
            if (idx === max) {
                stack_detach(node, stack, idx);
                moved = false;
            } else {
                stack_swap(node, idx + 1, idx);
                stack.active_id += 1;
                ext.auto_tiler?.update_stack(ext, node);
                moved = true;
            }
            break;
        }

        idx += 1;
    }

    return moved;
}

/** Swaps the window shown in the stack's tab widget for `window`. */
export function stack_replace(ext: Ext, node: NodeStack, window: ShellWindow) {
    if (!ext.auto_tiler) return;

    const stack = ext.auto_tiler.forest.stacks.get(node.idx);
    if (!stack) return;

    stack.replace(window);
}

/** Removes a window from a stack */
export function stack_remove(forest: Forest, node: NodeStack, entity: Entity): null | number {
    const stack = forest.stacks.get(node.idx);
    if (!stack) return null;
    const idx = stack.remove_tab(entity);
    if (idx !== null) node.entities.splice(idx, 1);
    return idx;
}

/** Swaps two positions in the stack's entity list. */
function stack_swap(node: NodeStack, from: number, to: number) {
    const tmp = node.entities[from];
    node.entities[from] = node.entities[to];
    node.entities[to] = tmp;
}

/** The data of a node, distinguished by `kind`. */
export type NodeADT = NodeFork | NodeWindow | NodeStack;

/** A tiling node may either refer to a window entity, or another fork entity */
export class Node {
    /** The actual data for this node */
    inner: NodeADT;

    constructor(inner: NodeADT) {
        this.inner = inner;
    }

    /** Create a fork variant of a `Node` */
    static fork(entity: Entity): Node {
        return new Node({ kind: NodeKind.FORK, entity });
    }

    /** Create the window variant of a `Node` */
    static window(entity: Entity): Node {
        return new Node({ kind: NodeKind.WINDOW, entity });
    }

    /** Create a stack variant of a `Node` with one window. `idx` is the stack's index in `Forest.stacks`. */
    static stacked(window: Entity, idx: number): Node {
        const node = new Node({
            kind: NodeKind.STACK,
            entities: [window],
            idx,
            rect: null,
        });

        return node;
    }

    /** Generates a string representation of the this value. */
    display(fmt: string): string {
        fmt += `{\n    kind: ${node_variant_as_string(this.inner.kind)},\n    `;

        switch (this.inner.kind) {
            // Fork + Window
            case 1:
            case 2:
                fmt += `entity: (${this.inner.entity})\n  }`;
                return fmt;
            // Stack
            case 3:
                fmt += `entities: ${this.inner.entities}\n  }`;
                return fmt;
        }
    }

    /** Check if the entity exists as a child of this stack */
    is_in_stack(entity: Entity): boolean {
        if (this.inner.kind === 3) {
            for (const compare of this.inner.entities) {
                if (Ecs.entity_eq(entity, compare)) return true;
            }
        }

        return false;
    }

    /** Asks if this fork is the fork we are looking for */
    is_fork(entity: Entity): boolean {
        return this.inner.kind === 1 && Ecs.entity_eq(this.inner.entity, entity);
    }

    /** Asks if this window is the window we are looking for */
    is_window(entity: Entity): boolean {
        return this.inner.kind === 2 && Ecs.entity_eq(this.inner.entity, entity);
    }

    /** Computes the target area of every window in this node and reports it to `record`. Nothing is moved yet. For stacks, the tab bar height is taken off the top and the stack is queued for a tab update. */
    measure(
        tiler: Forest,
        ext: Ext,
        parent: Entity,
        area: Rectangle,
        record: (win: Entity, parent: Entity, area: Rectangle) => void,
    ) {
        switch (this.inner.kind) {
            // Fork
            case 1:
                const fork = tiler.forks.get(this.inner.entity);
                if (fork && typeof record === 'function') {
                    fork.measure(tiler, ext, area, record);
                }

                break;
            // Window
            case 2:
                record(this.inner.entity, parent, area.clone());
                break;
            // Stack
            case 3:
                const tab_height = TAB_HEIGHT * ext.dpi;

                this.inner.rect = area.clone();
                this.inner.rect.y += tab_height;
                this.inner.rect.height -= tab_height;

                for (const entity of this.inner.entities) {
                    record(entity, parent, this.inner.rect);
                }

                if (ext.auto_tiler) {
                    ext.auto_tiler.forest.stack_updates.push([this.inner, parent]);
                }
        }
    }
}
