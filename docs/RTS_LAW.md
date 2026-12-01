# Police, FBI and courts in RTS gangster beta

The continuous-time police, Bureau and court simulation is the sole active law
system on `rts-development`. Legacy five-day saves migrate onto this live case
and warrant state when loaded.

## From a crime report to a verdict

1. **Witnesses report what they observed.** Nearby people may hear a disturbance,
   see a description or vehicle, recognize a face, or directly observe an
   offender. Distance, walls, darkness, stealth, fear and willingness to report
   affect what reaches the police. A body can prompt an inquiry without naming
   its killer. The simulation does not automatically disclose the actual culprit.
2. **Investigators collect evidence.** Officers travel to a reported scene or
   witness, examine the site and conduct interviews. Intelligence and saved
   career experience change scene and interview quality. A low-quality first
   examination may record an error; an independent officer can later review it
   and restore part of the lost evidence strength. A scene by itself never
   identifies the offender.
3. **Vehicle leads.** A witness can remember a full or partial fictional plate.
   Once interviewed, that plate can match the city's vehicle register and name
   the registered driver. It is a lead about the car, not proof that the owner
   was driving. A weak lead alone cannot issue a warrant.
4. **Warrants and arrests.** Sufficient identification and evidence can support
   a warrant. Officers search a last-known location rather than reading a hidden
   person's live destination. An officer must reach and see the suspect to make
   an arrest; an attempt can fail. Each detention is tied to its actual case.
5. **Interview and prosecution.** At the first custody review, an investigator
   can record no comment, an inconsistent account or a weak lead for follow-up.
   This is not an automatic confession and does not identify hidden crime truth.
   The prosecutor then charges, declines or requests more investigation. A
   favorable prosecutor requires stronger evidence before charging; an
   uncharged detention has a 24-game-hour deadline.
6. **Court and appeal.** Hearings normally take place one or two game days after
   charges. Lawyers, evidence, witnesses, jurors, prosecutors and judges affect
   the result. An accepted bribe can influence an RTS verdict, but it does not
   guarantee dismissal. After conviction, an available lawyer can file one
   $1,250 appeal; the court reviews it one game day later and may uphold or
   overturn the ruling. An appeal is not guaranteed to succeed.

## Careers, corruption and political pressure

Police, FBI agents, prosecutors, judges, mayors and police chiefs have saved
experience and integrity records. Their starting records vary without changing
the world's random-number stream. Experience and Intelligence affect evidence
quality and court work. Accepted bribes lower integrity and are recorded. A
favorable mayor or police chief can delay a qualifying investigation once by
90 game minutes; a corrupt investigator can delay a file once by three game
hours. Both deadlines persist in saves. Independent staff can review recorded
mistakes, and an investigation resumes after a finite delay.

Open **Book → Lawyer → Police and Bureau files** to view disclosed file details.
Asking a lawyer to investigate one reported crime is a single visit to the
courthouse. The review takes 30 game minutes after arrival; the panel shows
whether the lawyer is travelling or how many minutes remain, then the lawyer
returns to HQ. If assigned a staff car, the lawyer uses it for the trip.
The panel can show the lead officer's record, statements, plate matches,
investigative errors, political delays, detention-interview result, evidence and
prosecutor decision. Your lawyer or an investigator you have compromised can
obtain file information. Before disclosure, private evidence and officer
identity remain hidden.

## FBI

Federal leads come from reported kidnappings or hijackings, owner complaints,
disclosed tax records, or evidence already in a save. Agents travel to known
premises; they can observe actual illicit unloading and need to reach a site
before a search. Darkness and a legitimate freight manifest reduce detection.
Routine assignments respect weekends; urgent warrant and search work can
continue.

## Scope and saves

The clock runs at **24 real minutes per full game day at normal speed** across a
continuous seven-day week. Weekly accounts and sentence settlement remain, while
the city and crew positions never reset. Existing saves acquire optional case
and career fields on load, and legacy five-day saves normalize onto the live
RTS law and court state automatically.

This is an abstract simulation rather than a procedural courtroom recreation.
There is no forensic laboratory, player-directed interview dialogue, detailed
evidence-chain system or courthouse interior. Plate matching depends on a
reported vehicle sighting and a current vehicle registration; local searching
can fail. Balance still needs hands-on play.
