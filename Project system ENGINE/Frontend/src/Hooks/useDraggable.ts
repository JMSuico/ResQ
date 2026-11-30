// [Layer: Hooks]
// Responsibility: High-performance pointer-based draggable hook for modal cards, floating panels, and map overlays.
// Invariant: Strict TypeScript with ZERO 'any'. 100% Universal Lambda syntax (=>). Zero emojis.

import { useState, useRef, useCallback, useEffect } from 'react';

export interface DragPosition {
  readonly x: number;
  readonly y: number;
}

export interface UseDraggableOptions {
  readonly initialPosition?: DragPosition;
  readonly disabled?: boolean;
  readonly resetKey?: string | number | null;
  readonly clampOffset?: (pos: DragPosition) => DragPosition;
  readonly onDragStart?: () => void;
  readonly onDragEnd?: (finalPos: DragPosition) => void;
}

export interface UseDraggableReturn {
  readonly position: DragPosition;
  readonly isDragging: boolean;
  readonly dragHandleProps: {
    readonly onPointerDown: (e: React.PointerEvent) => void;
    readonly style: React.CSSProperties;
  };
  readonly setPosition: React.Dispatch<React.SetStateAction<DragPosition>>;
  readonly resetPosition: () => void;
}

/**
 * Universal draggable hook for modal cards and tactical HUD popups.
 * Enables smooth pointer/touch-driven dragging with optional boundary awareness.
 */
export const useDraggable = (options: UseDraggableOptions = {}): UseDraggableReturn => {
  const {
    initialPosition = { x: 0, y: 0 },
    disabled = false,
    resetKey = null,
    clampOffset,
    onDragStart,
    onDragEnd
  } = options;

  const [position, setPosition] = useState<DragPosition>(initialPosition);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const positionRef = useRef<DragPosition>(initialPosition);
  positionRef.current = position;

  const clampOffsetRef = useRef(clampOffset);
  clampOffsetRef.current = clampOffset;
  const onDragStartRef = useRef(onDragStart);
  onDragStartRef.current = onDragStart;
  const onDragEndRef = useRef(onDragEnd);
  onDragEndRef.current = onDragEnd;
  const activeCleanupRef = useRef<(() => void) | null>(null);

  const dragStartRef = useRef<{ pointerX: number; pointerY: number; startX: number; startY: number }>({
    pointerX: 0,
    pointerY: 0,
    startX: 0,
    startY: 0
  });

  // Automatically reset position when resetKey changes (e.g. when opening a different incident pin)
  useEffect(() => {
    activeCleanupRef.current?.();
    activeCleanupRef.current = null;
    positionRef.current = initialPosition;
    setPosition(initialPosition);
    setIsDragging(false);
  }, [resetKey]);

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
    };
  }, []);

  const resetPosition = useCallback((): void => {
    positionRef.current = initialPosition;
    setPosition(initialPosition);
    setIsDragging(false);
  }, [initialPosition]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent): void => {
      if (disabled) return;
      // Only respond to primary mouse button or touch
      if (e.button !== 0) return;

      const rawTarget = e.target as Node | null;
      const targetElement =
        rawTarget instanceof Element ? rawTarget : rawTarget?.parentElement ?? null;
      // Do not initiate drag if user clicked an interactive control inside header (e.g., Close button)
      if (
        targetElement &&
        (targetElement.closest('button, a, input, select, textarea, [role="button"], [data-no-drag]') !== null)
      ) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      activeCleanupRef.current?.();

      dragStartRef.current = {
        pointerX: e.clientX,
        pointerY: e.clientY,
        startX: positionRef.current.x,
        startY: positionRef.current.y
      };

      setIsDragging(true);
      if (onDragStartRef.current) onDragStartRef.current();

      const pointerId = e.pointerId;
      const currentTarget = e.currentTarget;
      try {
        currentTarget.setPointerCapture(pointerId);
      } catch {
        // Fallback for browsers that do not support pointer capture
      }

      const computeClampedPosition = (clientX: number, clientY: number): DragPosition => {
        const deltaX = clientX - dragStartRef.current.pointerX;
        const deltaY = clientY - dragStartRef.current.pointerY;
        const rawPos: DragPosition = {
          x: Math.round(dragStartRef.current.startX + deltaX),
          y: Math.round(dragStartRef.current.startY + deltaY)
        };
        return clampOffsetRef.current ? clampOffsetRef.current(rawPos) : rawPos;
      };

      const handlePointerMove = (moveEvent: PointerEvent): void => {
        const nextPos = computeClampedPosition(moveEvent.clientX, moveEvent.clientY);
        positionRef.current = nextPos;
        setPosition(nextPos);
      };

      const cleanupListeners = (): void => {
        try {
          if (currentTarget.hasPointerCapture(pointerId)) {
            currentTarget.releasePointerCapture(pointerId);
          }
        } catch {
          // Safe disposal
        }
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
        if (activeCleanupRef.current === cleanupListeners) {
          activeCleanupRef.current = null;
        }
      };

      const handlePointerUp = (upEvent: PointerEvent): void => {
        setIsDragging(false);
        cleanupListeners();

        const finalPos = computeClampedPosition(upEvent.clientX, upEvent.clientY);
        positionRef.current = finalPos;
        setPosition(finalPos);

        if (onDragEndRef.current) {
          onDragEndRef.current(finalPos);
        }
      };

      activeCleanupRef.current = cleanupListeners;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerUp);
    },
    [disabled]
  );

  return {
    position,
    isDragging,
    dragHandleProps: {
      onPointerDown: handlePointerDown,
      style: {
        cursor: disabled ? 'default' : isDragging ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none'
      }
    },
    setPosition,
    resetPosition
  };
};

export default useDraggable;
