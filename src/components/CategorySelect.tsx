import React, { useMemo } from 'react';
import type { Category } from '../types';

export const CATEGORY_ACTION_ADD = '__action_add_category__';
export const CATEGORY_ACTION_EDIT = '__action_edit_category__';
export const CATEGORY_ACTION_MANAGE = '__action_manage_categories__';

export interface OpenCategoriesOptions {
  mode?: 'list' | 'create';
  editCategory?: Category;
  onCreated?: (newSlug: string) => void;
}

interface CategorySelectProps {
  value: string;
  categories: Category[];
  groupedCategories?: [string, Category[]][];
  onChange: (slug: string) => void;
  onOpenCategories?: (options: OpenCategoriesOptions) => void;
  canEdit?: boolean;
  /** Optional leading option such as "All Categories" (value="all") or "Set Category..." (value="") */
  leadingOption?: { value: string; label: string };
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
}

export const CategorySelect: React.FC<CategorySelectProps> = ({
  value,
  categories,
  groupedCategories,
  onChange,
  onOpenCategories,
  canEdit = true,
  leadingOption,
  ariaLabel,
  className = 'input-theme rounded-lg px-2 py-1 text-xs cursor-pointer',
  disabled = false,
}) => {
  const groups = useMemo(() => {
    if (groupedCategories) return groupedCategories;
    const map = new Map<string, Category[]>();
    for (const c of categories) {
      const grp = c.group || 'Other';
      if (!map.has(grp)) map.set(grp, []);
      map.get(grp)!.push(c);
    }
    return Array.from(map.entries());
  }, [categories, groupedCategories]);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.slug === value) || null,
    [categories, value]
  );

  const showQuickActions = Boolean(onOpenCategories && canEdit);

  function handleSelectChange(nextVal: string) {
    if (nextVal === CATEGORY_ACTION_ADD && onOpenCategories) {
      onOpenCategories({
        mode: 'create',
        onCreated: (newSlug) => onChange(newSlug),
      });
      return;
    }
    if (nextVal === CATEGORY_ACTION_EDIT && onOpenCategories && selectedCategory) {
      onOpenCategories({
        mode: 'list',
        editCategory: selectedCategory,
      });
      return;
    }
    if (nextVal === CATEGORY_ACTION_MANAGE && onOpenCategories) {
      onOpenCategories({ mode: 'list' });
      return;
    }
    onChange(nextVal);
  }

  return (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(e) => handleSelectChange(e.target.value)}
      className={className}
    >
      {leadingOption && <option value={leadingOption.value}>{leadingOption.label}</option>}
      {groups.map(([grp, cats]) => (
        <optgroup key={grp} label={grp}>
          {cats.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.name}
            </option>
          ))}
        </optgroup>
      ))}
      {showQuickActions && (
        <optgroup label="── Manage Categories ──">
          <option value={CATEGORY_ACTION_ADD}>+ Add New Category...</option>
          {selectedCategory && (
            <option value={CATEGORY_ACTION_EDIT}>
              ✎ Edit &ldquo;{selectedCategory.name}&rdquo;...
            </option>
          )}
          <option value={CATEGORY_ACTION_MANAGE}>⚙ Manage All Categories...</option>
        </optgroup>
      )}
    </select>
  );
};
