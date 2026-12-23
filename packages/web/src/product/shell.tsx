'use client';

import { CopyIcon, StarIcon } from '@chakra-ui/icons';
import { useEffect, useState, type ReactNode } from 'react';

/** Compare a product page window with its top-level window. */
export function isEmbeddedFrame(current: unknown, top: unknown): boolean {
  return current !== top;
}

/** Whether the current product page is rendered inside another application's iframe. */
export function useEmbeddedFrame(): boolean {
  const [embedded, setEmbedded] = useState(false);
  useEffect(() => {
    setEmbedded(isEmbeddedFrame(window.self, window.top));
  }, []);
  return embedded;
}

export function ProductAppShell(props: {
  children: ReactNode;
  active?: 'knowledge' | 'skills';
  title?: string;
  embedded?: boolean;
}) {
  const detectedEmbedded = useEmbeddedFrame();
  const embedded = props.embedded ?? detectedEmbedded;
  return (
    <div className={embedded ? 'kb2-shell kb2-shell--embedded' : 'kb2-shell'}>
      <a className="kb2-skip-link" href="#kb2-main">
        跳到主要内容
      </a>
      {!embedded && (
        <aside className="kb2-rail" aria-label="主导航">
          <a className="kb2-brand" href="/dataset/list" aria-label="知 知识库首页">
            <span className="kb2-brand__mark">知</span>
            <span className="kb2-brand__text">知识库</span>
          </a>
          <nav className="kb2-rail__nav">
            <a
              href="/dataset/list"
              className="kb2-rail__item"
              aria-current={props.active === 'knowledge' ? 'page' : undefined}
            >
              <CopyIcon boxSize="22px" />
              <span>知识库</span>
            </a>
            <a
              href="/skills"
              className="kb2-rail__item"
              aria-current={props.active === 'skills' ? 'page' : undefined}
            >
              <StarIcon boxSize="20px" />
              <span>技能</span>
            </a>
          </nav>
          <div className="kb2-rail__footer" aria-hidden="true">
            <span>KB</span>
          </div>
        </aside>
      )}
      <div className="kb2-shell__body">
        {!embedded && (
          <header className="kb2-mobile-header">
            <a href="/dataset/list">知识库</a>
            <div className="kb2-mobile-header__links">
              <span>{props.title ?? '知识库'}</span>
            </div>
          </header>
        )}
        <main id="kb2-main" tabIndex={-1} className="kb2-shell__main">
          {props.children}
        </main>
      </div>
    </div>
  );
}
