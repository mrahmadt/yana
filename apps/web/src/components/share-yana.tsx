import { type CloseCard, REPOSITORY_URL, WEBSITE_URL } from '@app/contracts';
import { ArrowUpRight, Link } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { copyText } from '../chat/clipboard';
import { type Brand, BrandIcon } from './brand-icons';

// The share page of each site, with Yana's website and, where the site takes them, the words. LinkedIn and Facebook take
// only the address. Spaces are %20: some of the sites show a plus as a plus.
export function shareLinks(words: string): { id: Exclude<Brand, 'github'>; name: string; href: string }[] {
  const url = encodeURIComponent(WEBSITE_URL);
  const text = encodeURIComponent(words);
  return [
    { id: 'x', name: 'X', href: `https://x.com/intent/post?text=${text}&url=${url}` },
    { id: 'linkedin', name: 'LinkedIn', href: `https://www.linkedin.com/sharing/share-offsite/?url=${url}` },
    { id: 'facebook', name: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${url}` },
    { id: 'reddit', name: 'Reddit', href: `https://www.reddit.com/submit?url=${url}&title=${text}` },
    { id: 'whatsapp', name: 'WhatsApp', href: `https://wa.me/?text=${text}%20${url}` },
  ];
}

// Star on GitHub, and one icon for each site to share Yana on. Plain links: nothing of those sites is loaded. The server
// keeps that the person used one, so that the corner card never asks again; `onUse` runs after that.
export function ShareYana({ onUse }: { onUse?: (used: 'link' | 'copy') => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const use = (used: 'link' | 'copy') =>
    void api('POST', '/api/me/card/close', { kind: 'supported' } satisfies CloseCard).then(
      () => onUse?.(used),
      // Not kept, as when the server is off: the card may ask again.
      () => {},
    );
  return (
    <div className="stack-8">
      <div>
        <a
          className="button github"
          href={REPOSITORY_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => use('link')}
        >
          <BrandIcon brand="github" />
          {t('share.star')}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      </div>
      <div className="share-row">
        <span className="supporting">{t('share.title')}</span>
        {shareLinks(t('share.words')).map(({ id, name, href }) => (
          <a
            key={id}
            className="icon-button"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('share.on', { site: name })}
            title={t('share.on', { site: name })}
            onClick={() => use('link')}
          >
            <BrandIcon brand={id} className={`brand-${id}`} />
          </a>
        ))}
        <button
          type="button"
          className="icon-button"
          aria-label={t('share.copy')}
          title={t('share.copy')}
          onClick={async () => {
            setCopied(await copyText(WEBSITE_URL));
            use('copy');
          }}
        >
          <Link size={20} aria-hidden="true" />
        </button>
        <span className="supporting" role="status">
          {copied === true && t('share.copied')}
          {copied === false && t('share.copyFailed', { url: WEBSITE_URL })}
        </span>
      </div>
    </div>
  );
}
