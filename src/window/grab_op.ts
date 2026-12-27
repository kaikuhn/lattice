/** Tracks a window's rectangle during a resize, to tell which edge moved. */

import * as Movement from './movement.js';

import type { Entity } from '../core/ecs.js';
import type { Rectangle } from '../utils/rectangle.js';

/** The window being resized and its rectangle at the last step. */
export class GrabOp {
    entity: Entity;
    rect: Rectangle;

    constructor(entity: Entity, rect: Rectangle) {
        this.entity = entity;
        this.rect = rect;
    }

    /** Describes how `change` differs from the stored rectangle. */
    operation(change: Rectangle): Movement.Movement {
        return Movement.calculate(this.rect, change);
    }
}
