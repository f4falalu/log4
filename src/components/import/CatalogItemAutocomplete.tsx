/**
 * Item-catalog autocomplete.
 *
 * Promoted verbatim (plus `onClear` and a `disabled` pass-through) out of
 * src/pages/storefront/invoice/components/ManualEntryForm.tsx, where it was a
 * local unexported function. The requisition match-review table needs the same
 * control, and a second copy would drift.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import type { Item } from '@/types/items';

interface CatalogItemAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  onSelect: (item: Item) => void;
  items: Item[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  /** Renders a clear affordance when set. */
  onClear?: () => void;
  autoFocus?: boolean;
}

export function CatalogItemAutocomplete({
  value,
  onChange,
  onSelect,
  items,
  placeholder,
  className,
  disabled,
  onClear,
  autoFocus,
}: CatalogItemAutocompleteProps) {
  const [open, setOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(() => {
    if (!value || value.length < 1) return [];
    const search = value.toLowerCase();
    return items
      .filter(
        (item) =>
          (item.item_name || '').toLowerCase().includes(search) ||
          (item.product_code || '').toLowerCase().includes(search) ||
          (item.description || '').toLowerCase().includes(search),
      )
      .slice(0, 8);
  }, [value, items]);

  const showDropdown = open && suggestions.length > 0;

  useEffect(() => {
    setFocusedIndex(-1);
  }, [suggestions]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!showDropdown) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusedIndex((prev) => Math.min(prev + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && focusedIndex >= 0) {
      e.preventDefault();
      onSelect(suggestions[focusedIndex]);
      setOpen(false);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <Input
        ref={inputRef}
        value={value}
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => value && setOpen(true)}
        // Delay so a mousedown on a suggestion lands before the list unmounts.
        onBlur={() => setTimeout(() => setOpen(false), 200)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className={className}
        autoComplete="off"
      />
      {onClear && value && !disabled && (
        <button
          type="button"
          aria-label="Clear item"
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          onMouseDown={(e) => {
            e.preventDefault();
            onClear();
          }}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
      {showDropdown && (
        <div
          ref={listRef}
          className="absolute top-full left-0 right-0 z-[9999] mt-1 max-h-48 overflow-y-auto rounded-md border bg-popover shadow-md"
        >
          {suggestions.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className={`w-full text-left px-3 py-2 text-sm hover:bg-accent cursor-pointer ${
                idx === focusedIndex ? 'bg-accent' : ''
              }`}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
                setOpen(false);
              }}
            >
              <span className="font-medium">{item.item_name || item.description}</span>
              {item.unit_pack && <span className="text-muted-foreground ml-2">({item.unit_pack})</span>}
              {item.product_code && (
                <span className="text-muted-foreground ml-2 text-xs">- {item.product_code}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
