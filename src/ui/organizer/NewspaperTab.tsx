import { useEffect, useState } from 'react';
import { useGame } from '../../app/store';
import { NEWSPAPER_NAMES } from '../../sim/data/names';
import {
  getChronicleEditions,
  newspaperEdition,
  newspaperLead,
  newspaperNameIndex,
} from '../../sim/newspaper';
import type { Sim } from '../../sim/sim';
import type { NewsItem } from '../../sim/types';
import { MASTHEADS, art, pressPhoto } from '../art';
import { Empty } from '../common';
import { WEEK_DAYS } from '../WeekClock';

const SECTIONS: { id: NewsItem['section']; label: string }[] = [
  { id: 'front', label: 'Front Page' },
  { id: 'business', label: 'Business Moves' },
  { id: 'law', label: 'Law Enforcement' },
  { id: 'crime', label: 'Crimes' },
  { id: 'charity', label: 'Charitable' },
  { id: 'deaths', label: 'Deaths' },
  { id: 'politics', label: 'Political News' },
  { id: 'city', label: 'Around Town' },
];

/** The week's paper: "The City Chronicle" Sunday Broadsheet + Daily Press Wire. */
export function NewspaperTab() {
  const sim = useGame((s) => s.sim)!;
  useGame((s) => s.version);
  return <NewspaperContent sim={sim} />;
}

export function NewspaperContent({ sim }: { sim: Sim }) {
  const w = sim.world;
  const editions = getChronicleEditions(w);
  const latestEdition = editions[editions.length - 1]!;

  const [mode, setMode] = useState<'chronicle' | 'wire'>('chronicle');
  const [selectedWeek, setSelectedWeek] = useState<number>(latestEdition.week);
  const [section, setSection] = useState<NewsItem['section']>('front');

  const { paper, week: lastWeek, editionAt, items } = newspaperEdition(w, sim.playerGang.id);

  useEffect(() => {
    setSelectedWeek(latestEdition.week);
  }, [sim, latestEdition.week]);

  useEffect(() => setSection('front'), [sim, w.week, editionAt]);

  const activeEdition = editions.find((e) => e.week === selectedWeek) ?? latestEdition;
  const activeSection = items.some((n) => n.section === section) ? section : 'front';
  const all = items.filter((n) => n.section === activeSection);
  const lead = activeSection === 'front' ? newspaperLead(items) : null;
  const shown = lead ? all.filter((n) => n !== lead) : all;
  const paperIndex = paper ? newspaperNameIndex(w, paper) : 0;
  const paperName = NEWSPAPER_NAMES[paperIndex];
  const wirePhoto = lead
    ? pressPhoto(
        lead.section === 'front' ? 'front' : lead.section,
        (editionAt == null ? lastWeek * 7 : Math.floor(editionAt / 1440)) + paperIndex,
      )
    : null;
  const chroniclePhoto = pressPhoto(activeEdition.leadPhotoSection, activeEdition.week * 7 + paperIndex);

  const available = SECTIONS.filter(
    (s) => items.some((n) => n.section === s.id) || (s.id === 'front' && newspaperLead(items) != null),
  );

  return (
    <div className="newspaper">
      <div className="chronicle-toolbar">
        <div className="row wrap" style={{ gap: 4 }}>
          <button
            type="button"
            aria-pressed={mode === 'chronicle'}
            className={`btn sm${mode === 'chronicle' ? ' on' : ''}`}
            onClick={() => setMode('chronicle')}
          >
            The City Chronicle
          </button>
          <button
            type="button"
            aria-pressed={mode === 'wire'}
            className={`btn sm${mode === 'wire' ? ' on' : ''}`}
            onClick={() => setMode('wire')}
          >
            Daily Press Wire
          </button>
        </div>

        {mode === 'chronicle' && editions.length > 1 && (
          <div className="chronicle-archive" role="group" aria-label="Past editions">
            <span>Back Issues:</span>
            {editions.map((ed) => (
              <button
                key={ed.week}
                type="button"
                aria-pressed={ed.week === activeEdition.week}
                className={`btn sm${ed.week === activeEdition.week ? ' on' : ''}`}
                title={`${ed.dateLabel} — ${ed.bannerHeadline}`}
                onClick={() => setSelectedWeek(ed.week)}
              >
                #{ed.editionNumber}
              </button>
            ))}
          </div>
        )}
      </div>

      {mode === 'chronicle' ? (
        <div className="chronicle-broadsheet">
          <header className="chronicle-masthead">
            <div className="chronicle-ears">
              <span className="chronicle-ear">All The Underworld &amp; Civic News Fit To Print</span>
              <h2 className="chronicle-title">THE CITY CHRONICLE</h2>
              <span className="chronicle-ear">Weather: Crisp Harbour Fog · Late Final</span>
            </div>
            <div className="chronicle-meta">
              <span>Vol. XXXI · No. {activeEdition.editionNumber}</span>
              <span>New Temperance · {activeEdition.dateLabel}</span>
              <span>Sunday Broadsheet · Five Cents</span>
            </div>
          </header>

          <section className="chronicle-lead">
            <h1 className="chronicle-banner">{activeEdition.bannerHeadline}</h1>
            <p className="chronicle-deck">{activeEdition.leadDeck}</p>
            <div className="chronicle-lead-body">
              {chroniclePhoto && (
                <figure className="press-photo chronicle-photo">
                  <img src={chroniclePhoto} alt="" />
                </figure>
              )}
              <p>{activeEdition.leadBody}</p>
            </div>
          </section>

          <img className="rule-ornament" src={art('press/rule-ornament.png')} alt="" />

          <div className="chronicle-grid">
            <section className="chronicle-col">
              <h3 className="chronicle-col-head">Crime Beat &amp; Court Wire</h3>
              {activeEdition.crimeBeat.map((item, idx) => (
                <article key={idx} className="chronicle-item">
                  <h4>{item.headline}</h4>
                  <p>{item.body}</p>
                </article>
              ))}
              {activeEdition.obituaries.length > 0 && (
                <div className="chronicle-box chronicle-obits">
                  <h4>In Memoriam — Morgue Roll</h4>
                  <ul>
                    {activeEdition.obituaries.map((entry, idx) => (
                      <li key={idx}>{entry}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <section className="chronicle-col">
              <h3 className="chronicle-col-head">Police Blotter</h3>
              <div className="chronicle-box chronicle-public-enemy">
                <span className="chronicle-kicker">Precinct Watch · Public Enemy No. 1</span>
                {activeEdition.publicEnemy ? (
                  <>
                    <h4>{activeEdition.publicEnemy.bossName}</h4>
                    <div className="chronicle-sub">{activeEdition.publicEnemy.gangName}</div>
                    <p>{activeEdition.publicEnemy.heatSummary}</p>
                  </>
                ) : (
                  <p>
                    Police Chief reports no single syndicate figure atop the precinct warrant docket this
                    Sunday.
                  </p>
                )}
              </div>

              <h3 className="chronicle-col-head" style={{ marginTop: 12 }}>
                Underworld &amp; Commerce Desk
              </h3>
              <div className="chronicle-box chronicle-era-box">
                <span className="chronicle-kicker">Prohibition &amp; Precinct Bulletin</span>
                <p>
                  <strong>{activeEdition.marketDesk.prohibitionNote}</strong>
                </p>
              </div>
              {activeEdition.marketDesk.turfNotes.map((note, idx) => (
                <p key={idx} className="chronicle-turf-note">
                  {note}
                </p>
              ))}
            </section>
          </div>

          <img className="column-end" src={art('press/column-end.png')} alt="" />
        </div>
      ) : (
        <>
          <div className="masthead">
            {paper ? (
              <img className="masthead-img" src={MASTHEADS[paperIndex]} alt={paperName} />
            ) : (
              <h2>No newspaper available</h2>
            )}
            <div className="meta">
              <span>New Temperance</span>
              <span>
                {editionAt == null
                  ? lastWeek === 0
                    ? 'Opening edition'
                    : `Week ${lastWeek}`
                  : `${WEEK_DAYS[Math.floor(editionAt / 1440) % 7]} · Week ${Math.floor(editionAt / 10080) + 1} · Morning edition`}
              </span>
              <span>Two Cents</span>
            </div>
          </div>

          <div className="row wrap" style={{ gap: 4, marginBottom: 10 }}>
            {(available.length ? available : SECTIONS.slice(0, 1)).map((s) => (
              <button
                key={s.id}
                aria-pressed={activeSection === s.id}
                className={`btn sm${activeSection === s.id ? ' on' : ''}`}
                onClick={() => setSection(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>

          {lead && (
            <div className="lead" style={{ marginBottom: 12 }}>
              <h2>{lead.headline}</h2>
              {wirePhoto && (
                <figure className="press-photo">
                  <img src={wirePhoto} alt="" />
                </figure>
              )}
              <p>{lead.body}</p>
            </div>
          )}

          {shown.length === 0 ? (
            lead ? null : <Empty>No news under this heading.</Empty>
          ) : (
            <>
              <img className="rule-ornament" src={art('press/rule-ornament.png')} alt="" />
              <div className={shown.length > 2 ? 'paper-cols' : ''}>
                {shown.map((n, i) => (
                  <article key={i}>
                    <h3>{n.headline}</h3>
                    <p>{n.body}</p>
                  </article>
                ))}
              </div>
            </>
          )}

          <img className="column-end" src={art('press/column-end.png')} alt="" />
        </>
      )}
    </div>
  );
}
