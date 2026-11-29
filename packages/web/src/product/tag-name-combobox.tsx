'use client';

import { ChevronDownIcon, SearchIcon } from '@chakra-ui/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Tag } from './types';
import { ProductInput, ProductMenu, ProductMenuItem } from './ui';

export function TagNameCombobox(props: {
  value: string;
  options: Tag[];
  onChange: (tagId: string) => void;
  onManage: () => void;
  label?: string;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selected = props.options.find((tag) => tag.id === props.value);
  const filtered = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase('zh-CN');
    if (!keyword) return props.options;
    return props.options.filter((tag) => tag.label.toLocaleLowerCase('zh-CN').includes(keyword));
  }, [props.options, search]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => searchRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const close = () => {
    setOpen(false);
    setSearch('');
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="kb2-input kb2-tag-name-combobox"
        role="combobox"
        aria-label={props.label ?? '标签名称'}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((current) => !current)}
      >
        <span className={selected ? '' : 'is-placeholder'}>{selected?.label ?? '请选择标签'}</span>
        <ChevronDownIcon boxSize={3.5} />
      </button>
      <ProductMenu open={open} onClose={close} triggerElement={triggerRef.current} align="left">
        <div className="kb2-tag-name-menu">
          <label className="kb2-tag-name-menu__search">
            <SearchIcon boxSize={3.5} />
            <ProductInput
              ref={searchRef}
              value={search}
              placeholder="搜索标签"
              aria-label="搜索标签"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <div className="kb2-tag-name-menu__options" role="listbox" aria-label="可选标签">
            {filtered.length === 0 ? (
              <p>没有匹配标签</p>
            ) : (
              filtered.map((tag) => (
                <ProductMenuItem
                  key={tag.id}
                  onClick={() => {
                    props.onChange(tag.id);
                    setOpen(false);
                    setSearch('');
                  }}
                >
                  {tag.label}
                </ProductMenuItem>
              ))
            )}
          </div>
          <div className="kb2-tag-name-menu__divider" />
          <button
            type="button"
            role="menuitem"
            className="kb2-tag-name-menu__manage"
            onClick={() => {
              close();
              props.onManage();
            }}
          >
            标签管理
          </button>
        </div>
      </ProductMenu>
    </>
  );
}
