import React, { useEffect, useMemo, useState } from 'react';
import { Check, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import { CATEGORY_COLOR_PRESETS, DEFAULT_CATEGORY_GROUPS } from '../data/defaults';
import { useEscapeKey } from '../hooks/useEscapeKey';
import type { Category, Transaction, TxType } from '../types';

export interface CategoryInput {
  name: string;
  group: string;
  defaultType: TxType;
  color: string;
}

interface CategoriesModalProps {
  open: boolean;
  initialMode?: 'list' | 'create';
  initialEditCategory?: Category | null;
  categories: Category[];
  transactions: Transaction[];
  canEdit: boolean;
  onClose: () => void;
  onCreateCategory: (input: CategoryInput) => Promise<string | void>;
  onUpdateCategory: (category: Category, patch: CategoryInput) => Promise<void>;
  onDeleteCategory: (category: Category) => Promise<void>;
  onCategoryCreated?: (newSlug: string) => void;
}

const CUSTOM_GROUP_SENTINEL = '__custom__';

export const CategoriesModal: React.FC<CategoriesModalProps> = ({
  open,
  initialMode = 'list',
  initialEditCategory = null,
  categories,
  transactions,
  canEdit,
  onClose,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
  onCategoryCreated,
}) => {
  const [formMode, setFormMode] = useState<'none' | 'create' | 'edit'>('none');
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Form fields
  const [name, setName] = useState('');
  const [groupSelect, setGroupSelect] = useState<string>('Family');
  const [customGroup, setCustomGroup] = useState('');
  const [defaultType, setDefaultType] = useState<TxType>('expense');
  const [color, setColor] = useState('#06b6d4');

  useEscapeKey(open, onClose);

  const availableGroups = useMemo(() => {
    const set = new Set<string>(DEFAULT_CATEGORY_GROUPS);
    for (const c of categories) {
      if (c.group?.trim()) set.add(c.group.trim());
    }
    return Array.from(set);
  }, [categories]);

  const txCountBySlug = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of transactions) {
      counts.set(t.categoryId, (counts.get(t.categoryId) || 0) + 1);
    }
    return counts;
  }, [transactions]);

  const groupedCategories = useMemo(() => {
    const sorted = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
    const map = new Map<string, Category[]>();
    for (const c of sorted) {
      const grp = c.group || 'Other';
      if (!map.has(grp)) map.set(grp, []);
      map.get(grp)!.push(c);
    }
    return Array.from(map.entries());
  }, [categories]);

  useEffect(() => {
    if (!open) return;
    setConfirmDeleteSlug(null);
    if (initialEditCategory && canEdit) {
      startEdit(initialEditCategory);
    } else if (initialMode === 'create' && canEdit) {
      startCreate();
    } else {
      setFormMode('none');
      setEditingCat(null);
    }
  }, [open, initialMode, initialEditCategory, canEdit]);

  function startCreate() {
    setEditingCat(null);
    setName('');
    setGroupSelect('Family');
    setCustomGroup('');
    setDefaultType('expense');
    setColor(CATEGORY_COLOR_PRESETS[categories.length % CATEGORY_COLOR_PRESETS.length]);
    setConfirmDeleteSlug(null);
    setFormMode('create');
  }

  function startEdit(cat: Category) {
    setEditingCat(cat);
    setName(cat.name);
    setGroupSelect(cat.group || 'Lifestyle');
    setCustomGroup('');
    setDefaultType(cat.defaultType);
    setColor(cat.color || '#3b82f6');
    setConfirmDeleteSlug(null);
    setFormMode('edit');
  }

  function resetForm() {
    setFormMode('none');
    setEditingCat(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    const resolvedGroup =
      groupSelect === CUSTOM_GROUP_SENTINEL ? customGroup.trim() : groupSelect.trim();
    if (!trimmedName || !resolvedGroup) return;

    setSaving(true);
    try {
      const payload: CategoryInput = {
        name: trimmedName,
        group: resolvedGroup,
        defaultType,
        color,
      };
      if (formMode === 'edit' && editingCat) {
        await onUpdateCategory(editingCat, payload);
        resetForm();
        if (initialEditCategory) {
          onClose();
        }
      } else {
        const createdSlug = await onCreateCategory(payload);
        resetForm();
        if (createdSlug && onCategoryCreated) {
          onCategoryCreated(createdSlug);
          onClose();
        }
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete(cat: Category) {
    setSaving(true);
    try {
      await onDeleteCategory(cat);
      if (editingCat?.slug === cat.slug) {
        resetForm();
      }
      setConfirmDeleteSlug(null);
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60"
      onClick={onClose}
    >
      <div
        className="surface-card border rounded-2xl w-full max-w-2xl max-h-[85vh] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="p-4 border-b border-theme flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg soft-primary flex items-center justify-center">
              <Tag className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-base leading-tight">Categories</h3>
              <p className="text-xs text-muted">
                {canEdit
                  ? 'Add, rename, re-group, or customize colors for transaction & budget categories'
                  : 'Read-only view of workspace categories'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canEdit && formMode === 'none' && (
              <button
                onClick={startCreate}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                New Category
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
              aria-label="Close categories manager"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Create / Edit Category Form Panel */}
        {canEdit && formMode !== 'none' && (
          <form
            onSubmit={handleSubmit}
            className="p-4 surface-bg border-b border-theme space-y-3 text-xs shrink-0"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">
                {formMode === 'edit' ? `Edit "${editingCat?.name}"` : 'New Category'}
              </span>
              <button
                type="button"
                onClick={resetForm}
                className="text-muted hover:text-fg cursor-pointer"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="text-muted block mb-1">Category Name</label>
                <input
                  required
                  autoFocus
                  maxLength={64}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Kids Sports, Pets, Coffee"
                  className="input-theme w-full rounded-lg px-3 py-1.5"
                />
              </div>

              <div>
                <label className="text-muted block mb-1">Group</label>
                <select
                  value={groupSelect}
                  onChange={(e) => setGroupSelect(e.target.value)}
                  className="input-theme w-full rounded-lg px-2.5 py-1.5"
                >
                  {availableGroups.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                  <option value={CUSTOM_GROUP_SENTINEL}>+ Custom group...</option>
                </select>
                {groupSelect === CUSTOM_GROUP_SENTINEL && (
                  <input
                    required
                    maxLength={40}
                    value={customGroup}
                    onChange={(e) => setCustomGroup(e.target.value)}
                    placeholder="Enter group name"
                    className="input-theme w-full rounded-lg px-2.5 py-1.5 mt-1.5"
                  />
                )}
              </div>

              <div>
                <label className="text-muted block mb-1">Default Type</label>
                <select
                  value={defaultType}
                  onChange={(e) => setDefaultType(e.target.value as TxType)}
                  className="input-theme w-full rounded-lg px-2.5 py-1.5"
                >
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                  <option value="transfer">Transfer</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted mr-1">Color:</span>
                {CATEGORY_COLOR_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setColor(preset)}
                    className={`w-5 h-5 rounded-full flex items-center justify-center cursor-pointer transition ${
                      color.toLowerCase() === preset.toLowerCase()
                        ? 'ring-2 ring-offset-2 ring-[var(--primary)] ring-offset-[var(--bg)]'
                        : 'hover:scale-110'
                    }`}
                    style={{ backgroundColor: preset }}
                    title={preset}
                  >
                    {color.toLowerCase() === preset.toLowerCase() && (
                      <Check className="w-3 h-3 text-white" />
                    )}
                  </button>
                ))}
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-6 w-8 rounded border border-theme cursor-pointer ml-1"
                  title="Custom color"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={resetForm}
                  className="px-3 py-1.5 rounded-lg border border-theme surface-card cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {saving
                    ? 'Saving...'
                    : formMode === 'edit'
                      ? 'Save Changes'
                      : 'Create Category'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Grouped Category List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {groupedCategories.map(([groupName, cats]) => (
            <div key={groupName} className="surface-bg border border-theme rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 border-b border-theme flex items-center justify-between text-xs">
                <span className="font-semibold text-fg">{groupName}</span>
                <span className="text-muted tabular-nums">
                  {cats.length} {cats.length === 1 ? 'category' : 'categories'}
                </span>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {cats.map((cat) => {
                  const txCount = txCountBySlug.get(cat.slug) || 0;
                  const isProtected = cat.slug === 'uncategorized';
                  const isConfirmingDelete = confirmDeleteSlug === cat.slug;
                  const isEditingThis = formMode === 'edit' && editingCat?.slug === cat.slug;

                  return (
                    <div
                      key={cat.slug}
                      className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                        isEditingThis ? 'soft-primary' : 'surface-card'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: cat.color }}
                        />
                        <span className="font-medium text-sm text-fg truncate">{cat.name}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium capitalize ${
                            cat.defaultType === 'income'
                              ? 'soft-success'
                              : cat.defaultType === 'transfer'
                                ? 'soft-muted'
                                : 'soft-primary'
                          }`}
                        >
                          {cat.defaultType}
                        </span>
                        <span className="text-muted tabular-nums">
                          {txCount} {txCount === 1 ? 'tx' : 'txs'}
                        </span>
                      </div>

                      {canEdit && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isConfirmingDelete ? (
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] text-[var(--error)]">
                                {txCount > 0
                                  ? `Move ${txCount} tx${txCount === 1 ? '' : 's'} to Uncategorized?`
                                  : 'Delete category?'}
                              </span>
                              <button
                                disabled={saving}
                                onClick={() => handleConfirmDelete(cat)}
                                className="px-2 py-1 rounded-md bg-[var(--error)] text-white font-medium cursor-pointer disabled:opacity-50"
                              >
                                Delete
                              </button>
                              <button
                                onClick={() => setConfirmDeleteSlug(null)}
                                className="px-2 py-1 rounded-md border border-theme text-muted hover:text-fg cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                onClick={() => startEdit(cat)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-theme text-muted hover:text-fg hover:border-[var(--primary)] cursor-pointer transition"
                                title={`Edit ${cat.name}`}
                              >
                                <Pencil className="w-3 h-3" />
                                Edit
                              </button>
                              {!isProtected && (
                                <button
                                  onClick={() => setConfirmDeleteSlug(cat.slug)}
                                  className="p-1.5 rounded-md text-muted hover:text-[var(--error)] cursor-pointer transition"
                                  title={`Delete ${cat.name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
