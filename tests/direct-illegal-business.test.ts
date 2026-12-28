import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { defaultOptions, issueOrder, shutdownBuilding, validBuildingTarget } from '../src/sim/api';
import { VenturePlanner } from '../src/sim/ai/venturePlanner';
import { coverQuality } from '../src/sim/data/buildings';
import { destroyBuilding } from '../src/sim/execution/teamLifecycle';
import { Sim } from '../src/sim/sim';
import { buildingDoor, buildingsOfBlock, isBackRoomBuilding, ownedBuildings } from '../src/sim/world';

describe('direct back-room illegal business setup', () => {
  it('allows opening an illegal operation directly inside any owned trading business or apartment block without a centre lot', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 1931 });
    sim.world.phase = 'week';
    const world = sim.world;
    const gang = sim.playerGang;
    gang.cash = 100_000;

    // Pick a trading legal commercial front (e.g. cafe/poolHall) and an apartment block (tenement)
    const shop = Object.values(world.buildings).find(
      (b) => b.cls === 'commercial' && b.state === 'trading' && b.ownerGangId == null && b.hidesId == null,
    )!;
    const apartment = Object.values(world.buildings).find(
      (b) => b.cls === 'tenement' && b.state === 'trading' && b.ownerGangId == null && b.hidesId == null,
    )!;
    expect(shop).toBeDefined();
    expect(apartment).toBeDefined();

    shop.ownerGangId = gang.id;
    apartment.ownerGangId = gang.id;

    // Valid target directly on both the shop and the apartment block without touching lot 4!
    expect(
      validBuildingTarget(
        world,
        gang.id,
        'setUpBusiness',
        shop,
        defaultOptions({ businessTypeId: 'speakeasy' }),
      ),
    ).toBe(true);
    expect(
      validBuildingTarget(
        world,
        gang.id,
        'setUpBusiness',
        apartment,
        defaultOptions({ businessTypeId: 'numbersRacket' }),
      ),
    ).toBe(true);

    // Issue order directly targeting the apartment block and run the sim until it opens
    const teamId = gang.teamIds[0];
    const team = world.teams[teamId];
    const res = issueOrder(world, gang.id, {
      teamId,
      type: 'setUpBusiness',
      buildingIds: [apartment.id],
      opts: { businessTypeId: 'numbersRacket', manpower: Math.min(2, team.memberIds.length + 1) },
    });
    expect(res.ok).toBe(true);

    // Advance simulation until the crew completes the setup order
    for (let i = 0; i < 600 && apartment.hidesId == null; i++) {
      sim.advance(1, 1);
    }

    expect(apartment.hidesId).not.toBeNull();
    const hidden = world.buildings[apartment.hidesId!]!;
    expect(hidden).toBeDefined();
    expect(hidden.cls).toBe('illegal');
    expect(hidden.typeId).toBe('numbersRacket');
    expect(hidden.frontId).toBe(apartment.id);
    expect(hidden.ownerGangId).toBe(gang.id);
    expect(hidden.cover).toBeCloseTo(coverQuality('numbersRacket', apartment.typeId), 4);
    expect(isBackRoomBuilding(world, hidden)).toBe(true);
    expect(buildingsOfBlock(world, world.blocks[apartment.blockId]).some((b) => b.id === hidden.id)).toBe(true);
    // Street door routes through the apartment block's street entrance
    expect(buildingDoor(world, hidden)).toEqual(buildingDoor(world, apartment));

    // Cannot open a second illegal operation inside the same building while one is active
    expect(
      validBuildingTarget(
        world,
        gang.id,
        'setUpBusiness',
        apartment,
        defaultOptions({ businessTypeId: 'loanShark' }),
      ),
    ).toBe(false);

    // Save/restore validation passes cleanly with back-room illegal buildings
    const snapshot = JSON.parse(JSON.stringify(world));
    const restored = Sim.fromSave(snapshot);
    expect(restored.world.buildings[hidden.id]?.typeId).toBe('numbersRacket');

    // Shutting down the back-room illegal operation closes it cleanly and frees the front building
    const shut = shutdownBuilding(world, gang.id, hidden.id);
    expect(shut.ok).toBe(true);
    expect(apartment.hidesId).toBeNull();
    expect(world.buildings[hidden.id].cls).toBe('empty');
    expect(world.buildings[hidden.id].ownerGangId).toBeNull();
    expect(apartment.state).toBe('trading');
    expect(
      validBuildingTarget(
        world,
        gang.id,
        'setUpBusiness',
        apartment,
        defaultOptions({ businessTypeId: 'loanShark' }),
      ),
    ).toBe(true);
  });

  it('destroying a front building also removes its back-room illegal operation cleanly', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 1932 });
    sim.world.phase = 'week';
    const world = sim.world;
    const gang = sim.playerGang;
    gang.cash = 100_000;

    const front = Object.values(world.buildings).find(
      (b) => b.cls === 'commercial' && b.state === 'trading' && b.ownerGangId == null,
    )!;
    front.ownerGangId = gang.id;

    const teamId = gang.teamIds[0];
    expect(
      issueOrder(world, gang.id, {
        teamId,
        type: 'setUpBusiness',
        buildingIds: [front.id],
        opts: { businessTypeId: 'speakeasy', manpower: 2 },
      }).ok,
    ).toBe(true);
    for (let i = 0; i < 600 && front.hidesId == null; i++) sim.advance(1, 1);

    const hiddenId = front.hidesId!;
    expect(world.buildings[hiddenId]).toBeDefined();

    destroyBuilding(world, front);
    expect(front.hidesId).toBeNull();
    expect(world.buildings[hiddenId].cls).toBe('empty');
    expect(world.buildings[hiddenId].ownerGangId).toBeNull();
  });

  it('lets rival AI VenturePlanner open illegal operations directly on owned fronts without buying a centre lot', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 1933 });
    const world = sim.world;
    const rival = Object.values(world.gangs).find((g) => !g.isPlayer)!;
    rival.cash = 40_000;

    // Give rival an owned trading cafe on a block with NO vacant centre lot (occupy centre lot)
    const cafe = Object.values(world.buildings).find(
      (b) => b.typeId === 'cafe' && b.state === 'trading' && b.ownerGangId == null,
    )!;
    cafe.ownerGangId = rival.id;
    cafe.knowledge[rival.id] = 4;
    for (const lid of world.blocks[cafe.blockId].lotIds) {
      const lot = world.lots[lid];
      if (lot.index === 4) {
        const c = world.buildings[lot.buildingId];
        if (c) c.ownerGangId = Object.values(world.gangs).find((g) => g.isPlayer)!.id;
      }
    }

    // Clear other unencumbered owned fronts so VenturePlanner focuses on this cafe
    for (const b of ownedBuildings(world, rival.id)) {
      if (b.id !== cafe.id && b.cls !== 'illegal' && b.hidesId == null) b.ownerGangId = null;
    }

    const venture = VenturePlanner.selectDoctrineVenture(world, rival);
    expect(venture).not.toBeNull();
    expect(venture!.stage).toBe('setupIllicit');
    expect(venture!.frontBuildingId).toBe(cafe.id);
    expect(venture!.centreBuildingId).toBeUndefined();
  });
});
