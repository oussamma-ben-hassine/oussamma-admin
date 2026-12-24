import React, { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';

interface SwipeableNotifCardProps {
  className?: string;
  onDelete: () => void | Promise<void>;
  onClick?: () => void;
  children: (triggerDelete: () => void) => React.ReactNode;
}

const SWIPE_THRESHOLD = 88;
const MAX_DRAG = 132;

export const SwipeableNotifCard: React.FC<SwipeableNotifCardProps> = ({
  className = '',
  onDelete,
  onClick,
  children,
}) => {
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const lockedRef = useRef<'none' | 'x' | 'y'>('none');
  const draggingRef = useRef(false);
  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [removing, setRemoving] = useState(false);

  const triggerDelete = () => {
    if (removing) return;
    setRemoving(true);
    setOffsetX(-420);
    window.setTimeout(() => {
      onDelete();
    }, 220);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (removing) return;
    const t = e.touches[0];
    if (!t) return;
    startXRef.current = t.clientX;
    startYRef.current = t.clientY;
    lockedRef.current = 'none';
    draggingRef.current = true;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!draggingRef.current || removing) return;
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - startXRef.current;
    const dy = t.clientY - startYRef.current;

    if (lockedRef.current === 'none') {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.35 && dx < 0) {
        lockedRef.current = 'x';
        setDragging(true);
      } else {
        lockedRef.current = 'y';
        draggingRef.current = false;
        return;
      }
    }

    if (lockedRef.current === 'x') {
      const clamped = Math.max(-MAX_DRAG, Math.min(0, dx));
      setOffsetX(clamped);
    }
  };

  const handleTouchEnd = () => {
    if (lockedRef.current === 'x') {
      if (offsetX <= -SWIPE_THRESHOLD) {
        triggerDelete();
      } else {
        setOffsetX(0);
      }
    }
    draggingRef.current = false;
    lockedRef.current = 'none';
    setDragging(false);
  };

  const armed = offsetX <= -SWIPE_THRESHOLD;
  const backdropOpacity = Math.min(1, Math.abs(offsetX) / 56);

  return (
    <div className={`swipe-wrap ${removing ? 'removing' : ''}`}>
      <div
        className={`swipe-backdrop ${armed ? 'armed' : ''}`}
        style={{ opacity: removing ? 1 : backdropOpacity }}
        aria-hidden="true"
      >
        <span className="swipe-backdrop-label">
          <Trash2 size={17} />
          <span>{armed ? 'Relâcher' : 'Supprimer'}</span>
        </span>
      </div>

      <div
        className={`ncard ${className}`}
        style={{
          transform: offsetX !== 0 ? `translateX(${offsetX}px)` : undefined,
          transition: dragging
            ? 'none'
            : 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease, border-color 0.16s ease, box-shadow 0.16s ease',
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onClick={() => {
          if (Math.abs(offsetX) < 8 && onClick) onClick();
        }}
      >
        {children(triggerDelete)}
      </div>
    </div>
  );
};
