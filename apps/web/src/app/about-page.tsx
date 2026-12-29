import { type AboutView, DOCS_URL, LICENSE_NAME, REPOSITORY_PUBLIC, REPOSITORY_URL, WEBSITE_URL } from '@app/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  BookOpen,
  Bug,
  CheckCircle2,
  ChevronRight,
  FileText,
  Globe,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import kiteDark from '../../../../brand/logo/svg/yana-kite-color-dark.svg';
import kiteLight from '../../../../brand/logo/svg/yana-kite-color-light.svg';
import { api } from '../api';
import { BrandIcon } from '../components/brand-icons';
import { Loading } from '../components/loading';
import { LoadProblem } from '../components/page-state';
import { ShareYana } from '../components/share-yana';
import { commaList, formatDate } from '../i18n/format';
import { cornerCard } from './corner-card';
import { SettingsPage } from './settings-pages';

// The documentation in the person's language; English is at the root.
const DOCS_PATHS: Record<string, string> = { ar: '/ar/', es: '/es/' };

const day = (iso: string) => formatDate(iso, { dateStyle: 'long' });

function Fact({ name, ltr, children }: { name: string; ltr?: boolean; children: ReactNode }) {
  return (
    <div className="vault-field">
      <dt>{name}</dt>
      <dd>
        <span className="vault-value">{ltr ? <bdi dir="ltr">{children}</bdi> : <bdi>{children}</bdi>}</span>
      </dd>
    </div>
  );
}

// A line that opens a page outside the app.
function OutRow({ icon, title, text, href }: { icon: ReactNode; title: string; text: string; href: string }) {
  return (
    <li>
      <a className="row-card-row" href={href} target="_blank" rel="noopener noreferrer">
        {icon}
        <span className="grow tight">
          <span className="label">{title}</span>
          <span className="supporting">{text}</span>
        </span>
        <ArrowUpRight size={16} aria-hidden="true" />
      </a>
    </li>
  );
}

// `repositoryPublic`: false hides the links to GitHub and the ways to support Yana.
export function About({
  about,
  repositoryPublic = REPOSITORY_PUBLIC,
}: {
  about: AboutView;
  repositoryPublic?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  return (
    <>
      <section className="card about-yana">
        <img className="logo-light" src={kiteLight} alt="" />
        <img className="logo-dark" src={kiteDark} alt="" />
        <div className="grow stack-4">
          <h2>{t('about.yana', { version: about.version })}</h2>
          <p className="supporting">{t('about.line')}</p>
          {about.upToDate && (
            <p className="status passed">
              <CheckCircle2 size={16} aria-hidden="true" />
              {t('settings.updates.upToDate')}
            </p>
          )}
          {about.newer && (
            <>
              <p>{t('settings.updates.ready', { version: about.newer })}</p>
              <p>
                <Link to="/settings/server/updates">{t('cards.seeUpdate')}</Link>
              </p>
            </>
          )}
        </div>
      </section>
      {repositoryPublic && (
        <section className="stack-8">
          <h2>{t('cards.support')}</h2>
          <div className="card">
            {/* The corner card may be asking the same now. */}
            <ShareYana onUse={() => void client.invalidateQueries({ queryKey: cornerCard })} />
          </div>
        </section>
      )}
      <section className="stack-8">
        <h2>{t('settings.groups.server')}</h2>
        <dl className="card vault-fields lines">
          <Fact name={t('about.name')}>{about.name}</Fact>
          <Fact name={t('about.address')} ltr>
            {about.address}
          </Fact>
          <Fact name={t('about.version')}>
            {about.publishedAt
              ? t('about.versionPublished', { version: about.version, date: day(about.publishedAt) })
              : about.version}
          </Fact>
          {about.installedAt && <Fact name={t('about.installed')}>{day(about.installedAt)}</Fact>}
          <Fact name={t('about.system')}>{commaList([about.system.os, about.system.processor])}</Fact>
          <Fact name={t('about.database')} ltr>
            {about.database}
          </Fact>
        </dl>
      </section>
      <section className="stack-8">
        <h2>{t('about.help')}</h2>
        <ul className="card row-card">
          <li>
            <Link className="row-card-row" to="/settings/server/about/report">
              <Bug size={18} aria-hidden="true" />
              <span className="grow tight">
                <span className="label">{t('about.report')}</span>
                <span className="supporting">{t('about.reportText')}</span>
              </span>
              <ChevronRight size={16} className="flip-rtl" aria-hidden="true" />
            </Link>
          </li>
        </ul>
      </section>
      <section className="stack-8">
        <h2>{t('about.links')}</h2>
        <ul className="card row-card">
          {repositoryPublic && (
            <>
              <OutRow
                icon={<Sparkles size={18} aria-hidden="true" />}
                title={t('about.news')}
                text={t('about.newsText')}
                href={`${REPOSITORY_URL}/releases`}
              />
              <OutRow
                icon={<BrandIcon brand="github" size={18} />}
                title={t('about.source')}
                text={REPOSITORY_URL.replace('https://', '')}
                href={REPOSITORY_URL}
              />
            </>
          )}
          <OutRow
            icon={<BookOpen size={18} aria-hidden="true" />}
            title={t('about.docs')}
            text={DOCS_URL.replace('https://', '')}
            href={DOCS_URL + (DOCS_PATHS[i18n.language] ?? '/')}
          />
          <OutRow
            icon={<Globe size={18} aria-hidden="true" />}
            title={t('about.website')}
            text={WEBSITE_URL.replace('https://', '')}
            href={WEBSITE_URL}
          />
        </ul>
      </section>
      <section className="stack-8">
        <h2>{t('about.legal')}</h2>
        <ul className="card row-card">
          <OutRow
            icon={<FileText size={18} aria-hidden="true" />}
            title={t('about.terms')}
            text={t('about.forCloud')}
            href={`${WEBSITE_URL}/terms`}
          />
          <OutRow
            icon={<ShieldCheck size={18} aria-hidden="true" />}
            title={t('about.privacy')}
            text={t('about.forCloud')}
            href={`${WEBSITE_URL}/privacy`}
          />
          {repositoryPublic && (
            <OutRow
              icon={<Scale size={18} aria-hidden="true" />}
              title={t('about.license')}
              text={LICENSE_NAME}
              href={`${REPOSITORY_URL}/blob/main/LICENSE`}
            />
          )}
        </ul>
      </section>
    </>
  );
}

export function AboutPage() {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ['settings', 'about'],
    queryFn: () => api<AboutView>('GET', '/api/settings/about'),
  });
  return (
    <SettingsPage group="server" groupName={t('settings.groups.server')} title={t('settings.pages.server.about')}>
      {query.data ? (
        <About about={query.data} />
      ) : query.error ? (
        <LoadProblem error={query.error} busy={query.isFetching} onRetry={() => void query.refetch()} />
      ) : (
        <Loading label={t('about.loading')} page />
      )}
    </SettingsPage>
  );
}
