// Object Definitions Catalog & Schema Registries (ADR-0010)
// Defines immutable templates for Items, Keys, Containers, Devices, Mechanisms, and Pickups.

export const OBJECT_CATEGORIES = {
  ITEM: 'item',
  WORLD_OBJECT: 'world_object'
};

export const ITEM_CATEGORIES = {
  CONSUMABLE: 'consumable',
  EQUIPMENT:  'equipment',
  MATERIAL:   'material',
  KEY:        'key',
  TOOL:       'tool',
  QUEST:      'quest',
  ARTIFACT:   'artifact',
  CURRENCY:   'currency'
};

export const WORLD_OBJECT_TYPES = {
  STATIC:    'static',
  DOOR:      'door',
  PORTAL:    'portal',
  CONTAINER: 'container',
  MECHANISM: 'mechanism',
  DEVICE:    'device',
  PICKUP:    'pickup',
  PROP:      'prop',
  HAZARD:    'hazard'
};

export const OBJECT_DEFINITIONS = {};

export function registerObjectDefinition(def) {
  if (!def || !def.definitionId) {
    throw new Error('registerObjectDefinition requires a definition with definitionId');
  }
  const isItem = def.category === OBJECT_CATEGORIES.ITEM;
  const normalized = Object.assign({
    stackable: isItem ? Boolean(def.stackable !== false) : false,
    carryable: isItem ? true : false
  }, def);
  OBJECT_DEFINITIONS[normalized.definitionId] = Object.freeze(normalized);
  return OBJECT_DEFINITIONS[normalized.definitionId];
}

export function getObjectDefinition(defId) {
  return OBJECT_DEFINITIONS[defId] || null;
}

export function hasObjectDefinition(defId) {
  return Boolean(OBJECT_DEFINITIONS[defId]);
}

// ============================================================================
// CORE DEFINITION TEMPLATES
// ============================================================================

// 1. KEY DEFINITIONS (Credentials & Keys for Locks & Vaults)
registerObjectDefinition({
  definitionId: 'key_iron_common',
  category: OBJECT_CATEGORIES.ITEM,
  itemCategory: ITEM_CATEGORIES.KEY,
  name: 'Iron Skeleton Key',
  namePlural: 'Iron Skeleton Keys',
  description: 'A sturdy iron skeleton key capable of opening common dungeon doors and chests.',
  icon: '🗝️',
  rarity: 'common',
  baseValue: 15,
  isStackable: true,
  maxStackSize: 10,
  tags: ['key', 'metal', 'common_key', 'key.common_iron'],
  defaultComponents: {
    key: {
      keyTag: 'key.common_iron',
      securityLevel: 1,
      consumeOnUse: true
    }
  }
});

registerObjectDefinition({
  definitionId: 'key_vault_dwarven',
  category: OBJECT_CATEGORIES.ITEM,
  itemCategory: ITEM_CATEGORIES.KEY,
  name: 'Dwarven Vault Key',
  namePlural: 'Dwarven Vault Keys',
  description: 'An intricately notched brass key bearing the seal of the Dwarven Guild Cartographers.',
  icon: '🗝️',
  rarity: 'rare',
  baseValue: 60,
  isStackable: true,
  maxStackSize: 5,
  tags: ['key', 'dwarven', 'vault_key', 'key.dwarven_vault'],
  defaultComponents: {
    key: {
      keyTag: 'key.dwarven_vault',
      securityLevel: 2,
      consumeOnUse: true
    }
  }
});

registerObjectDefinition({
  definitionId: 'key_rune_celestial',
  category: OBJECT_CATEGORIES.ITEM,
  itemCategory: ITEM_CATEGORIES.KEY,
  name: 'Celestial Rune Sigil',
  namePlural: 'Celestial Rune Sigils',
  description: 'A glowing triangular star-stone pulsing with astral resonance.',
  icon: '💠',
  rarity: 'epic',
  baseValue: 180,
  isStackable: true,
  maxStackSize: 3,
  tags: ['key', 'astral', 'rune_key', 'key.celestial_rune'],
  defaultComponents: {
    key: {
      keyTag: 'key.celestial_rune',
      securityLevel: 3,
      consumeOnUse: true
    }
  }
});

// 2. WORLD PICKUP DEFINITION (Ground Item Wrapper)
registerObjectDefinition({
  definitionId: 'pickup_world_item',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PICKUP,
  name: 'Item Pickup',
  description: 'An item resting upon the dungeon floor.',
  stackable: true,
  tags: ['pickup', 'ground_loot'],
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    interactable: {
      prompt: 'Pick up item',
      autoTriggerOnStep: true,
      actions: {
        pickup: {
          id: 'pickup',
          name: 'Take Item',
          requirements: null,
          costs: null,
          effects: [{ type: 'pickupItem' }]
        }
      }
    }
  }
});

// 3. CONTAINER DEFINITION (Gilded Vault Chest)
registerObjectDefinition({
  definitionId: 'container_vault_chest',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.CONTAINER,
  name: 'Gilded Vault Chest',
  description: 'A banded ironbound oak chest containing ancient vault treasures.',
  tags: ['chest', 'container', 'treasure'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false, // Closed chest blocks movement
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    durability: { hp: 40, maxHp: 40, armor: 4 },
    interactable: {
      prompt: 'Open chest',
      autoTriggerOnStep: false,
      actions: {
        open: {
          id: 'open',
          name: 'Open Chest',
          requirements: {
            op: 'OR',
            rules: [
              { type: 'objectState', axis: 'security', value: 'unlocked' },
              { type: 'hasItemTag', tag: 'key.common_iron' }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'grantChestLoot' }
          ]
        }
      }
    }
  }
});

// 4. DEVICE DEFINITIONS (Subterranean Astral Shrines)
registerObjectDefinition({
  definitionId: 'device_shrine_celestial',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DEVICE,
  name: 'Celestial Renewal Shrine',
  description: 'A carved quartz dais radiating soothing lunar luminescence.',
  tags: ['shrine', 'celestial', 'healing'],
  defaultState: {
    mechanical: 'closed', // 'closed' means active/unused
    security: 'unlocked',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    interactable: {
      prompt: 'Pray at Shrine',
      actions: {
        bless: {
          id: 'bless',
          name: 'Receive Blessing',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'closed' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' }, // 'open' means used
            { type: 'applyShrineBlessing', shrineId: 'shrine_renewal' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'device_shrine_starfire',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DEVICE,
  name: 'Starfire Blessing Shrine',
  description: 'A blazing obelisk crowned with an incandescent astralite flame.',
  tags: ['shrine', 'starfire', 'combat_buff'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    interactable: {
      prompt: 'Claim Starfire',
      actions: {
        bless: {
          id: 'bless',
          name: 'Receive Starfire',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'closed' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'applyShrineBlessing', shrineId: 'shrine_starfire' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'device_shrine_aegis',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DEVICE,
  name: 'Astral Aegis Shrine',
  description: 'A crystalline pillar casting a protective shield of diamond light.',
  tags: ['shrine', 'aegis', 'defense_buff'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    interactable: {
      prompt: 'Attune Aegis',
      actions: {
        bless: {
          id: 'bless',
          name: 'Attune Shield',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'closed' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'applyShrineBlessing', shrineId: 'shrine_aegis' }
          ]
        }
      }
    }
  }
});

// 5. MECHANISM DEFINITIONS (Runic Traps)
registerObjectDefinition({
  definitionId: 'mechanism_trap_spikes',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.MECHANISM,
  name: 'Subterranean Spike Trap',
  description: 'Concealed pressure-plate mechanism driving spring-loaded steel spikes.',
  tags: ['trap', 'spikes', 'physical'],
  defaultState: {
    mechanical: 'closed', // ready to trigger
    security: 'unlocked',
    discovery: 'unknown', // hidden until spotted
    structural: 'intact'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    trap: {
      trapId: 'spikes',
      damage: 18,
      effect: 'bleed',
      detectDc: 12,
      disarmDc: 13
    },
    interactable: {
      prompt: 'Disarm Spike Trap',
      actions: {
        disarm: {
          id: 'disarm',
          name: 'Disarm Trap',
          requirements: {
            op: 'OR',
            rules: [
              { type: 'requiredClass', classId: 'thief' },
              { type: 'requiredClass', classId: 'ranger' },
              { type: 'minStat', stat: 'dex', value: 16 }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'disabled' },
            { type: 'disarmTrap' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'mechanism_trap_flame',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.MECHANISM,
  name: 'Runic Flame Jet Trap',
  description: 'Ancient carved floor rune triggering a column of pressurized magma flame.',
  tags: ['trap', 'flame', 'elemental'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'unknown',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    trap: {
      trapId: 'flame',
      damage: 24,
      effect: 'burn',
      detectDc: 14,
      disarmDc: 15
    },
    interactable: {
      prompt: 'Disarm Flame Rune',
      actions: {
        disarm: {
          id: 'disarm',
          name: 'Disarm Flame Rune',
          requirements: {
            op: 'OR',
            rules: [
              { type: 'requiredClass', classId: 'thief' },
              { type: 'minStat', stat: 'dex', value: 18 }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'disabled' },
            { type: 'disarmTrap' }
          ]
        }
      }
    }
  }
});

// ============================================================================
// 6. DOOR DEFINITIONS (Multi-State Barriers, Portcullises & Secret Entrances)
// ============================================================================

registerObjectDefinition({
  definitionId: 'door_wood_hinged',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DOOR,
  name: 'Wooden Dungeon Door',
  description: 'A reinforced oak plank door bound with forged iron bands.',
  tags: ['door', 'wood', 'hinged', 'bashable'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: false,
    light: false,
    sound: true,
    projectiles: false,
    magic: false
  },
  defaultComponents: {
    durability: { hp: 35, maxHp: 35, armor: 2, canBeForced: true },
    lock: {
      lockType: 'mechanical',
      keyTag: 'key.common_iron',
      pickDifficulty: 12,
      forceDifficulty: 14
    },
    interactable: {
      prompt: 'Operate Wooden Door',
      actions: {
        open: {
          id: 'open',
          name: 'Open Door',
          requirements: { type: 'objectState', axis: 'security', value: 'unlocked' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'updatePermeability', movement: true, lineOfSight: true, light: true, projectiles: true, magic: true }
          ]
        },
        close: {
          id: 'close',
          name: 'Close Door',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'open' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'closed' },
            { type: 'updatePermeability', movement: false, lineOfSight: false, light: false, projectiles: false, magic: false }
          ]
        },
        unlock: {
          id: 'unlock',
          name: 'Unlock with Key',
          requirements: { type: 'hasItemTag', tag: 'key.common_iron' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'security', value: 'unlocked' }
          ]
        },
        pick_lock: {
          id: 'pick_lock',
          name: 'Pick Lock',
          requirements: {
            op: 'OR',
            rules: [
              { type: 'requiredClass', classId: 'thief' },
              { type: 'minStat', stat: 'dex', value: 15 }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'security', value: 'unlocked' }
          ]
        },
        bash: {
          id: 'bash',
          name: 'Force / Bash Door',
          requirements: null,
          costs: null,
          effects: [
            { type: 'bashDoor' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'door_iron_reinforced',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DOOR,
  name: 'Reinforced Iron Door',
  description: 'A heavy riveted iron plate door with a dual-tumbler keyway.',
  tags: ['door', 'metal', 'reinforced', 'vault_door', 'bashable'],
  defaultState: {
    mechanical: 'closed',
    security: 'locked',
    discovery: 'revealed',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: false,
    light: false,
    sound: false,
    projectiles: false,
    magic: false
  },
  defaultComponents: {
    durability: { hp: 80, maxHp: 80, armor: 8, canBeForced: true },
    lock: {
      lockType: 'mechanical',
      keyTag: 'key.common_iron',
      pickDifficulty: 16,
      forceDifficulty: 20
    },
    interactable: {
      prompt: 'Operate Iron Door',
      actions: {
        open: {
          id: 'open',
          name: 'Open Door',
          requirements: { type: 'objectState', axis: 'security', value: 'unlocked' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'updatePermeability', movement: true, lineOfSight: true, light: true, projectiles: true, magic: true }
          ]
        },
        close: {
          id: 'close',
          name: 'Close Door',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'open' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'closed' },
            { type: 'updatePermeability', movement: false, lineOfSight: false, light: false, projectiles: false, magic: false }
          ]
        },
        unlock: {
          id: 'unlock',
          name: 'Unlock with Iron Key',
          requirements: { type: 'hasItemTag', tag: 'key.common_iron' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'security', value: 'unlocked' }
          ]
        },
        pick_lock: {
          id: 'pick_lock',
          name: 'Pick Heavy Lock',
          requirements: {
            op: 'AND',
            rules: [
              { type: 'requiredClass', classId: 'thief' },
              { type: 'minStat', stat: 'dex', value: 16 }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'security', value: 'unlocked' }
          ]
        },
        bash: {
          id: 'bash',
          name: 'Bash Iron Door',
          requirements: null,
          costs: null,
          effects: [
            { type: 'bashDoor' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'door_iron_portcullis',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DOOR,
  name: 'Iron Portcullis',
  description: 'A heavy vertical wrought-iron grating allowing clear line of sight while preventing physical entry.',
  tags: ['door', 'metal', 'portcullis', 'grated'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,     // Closed portcullis blocks physical footsteps!
    lineOfSight: true,  // Grate allows full line of sight!
    light: true,        // Torchlight penetrates the bars!
    sound: true,        // Sounds travel freely!
    projectiles: true,  // Arrows and spell attacks shoot straight through the bars!
    magic: true
  },
  defaultComponents: {
    durability: { hp: 120, maxHp: 120, armor: 10, canBeForced: false },
    lock: {
      lockType: 'mechanism',
      keyTag: 'key.portcullis_lever'
    },
    interactable: {
      prompt: 'Inspect Portcullis',
      actions: {
        open: {
          id: 'open',
          name: 'Lift Portcullis',
          requirements: { type: 'objectState', axis: 'security', value: 'unlocked' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'updatePermeability', movement: true, lineOfSight: true, light: true, projectiles: true, magic: true }
          ]
        },
        close: {
          id: 'close',
          name: 'Drop Portcullis',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'open' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'closed' },
            { type: 'updatePermeability', movement: false, lineOfSight: true, light: true, projectiles: true, magic: true }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'door_secret_stone',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DOOR,
  name: 'Concealed Secret Door',
  description: 'A revolving masonry panel chiseled to blend indistinguishably into the surrounding ashlar dungeon walls.',
  tags: ['door', 'secret', 'stone', 'hidden'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'unknown',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: false,
    light: false,
    sound: false,
    projectiles: false,
    magic: false
  },
  defaultComponents: {
    discovery: {
      detectDc: 13,
      isSecret: true
    },
    durability: { hp: 60, maxHp: 60, armor: 6, canBeForced: true },
    interactable: {
      prompt: 'Secret Stone Passage',
      actions: {
        reveal: {
          id: 'reveal',
          name: 'Reveal Secret Door',
          requirements: {
            op: 'OR',
            rules: [
              { type: 'requiredClass', classId: 'thief' },
              { type: 'requiredClass', classId: 'ranger' },
              { type: 'minStat', stat: 'int', value: 14 }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'discovery', value: 'revealed' }
          ]
        },
        open: {
          id: 'open',
          name: 'Pivot Secret Wall',
          requirements: { type: 'objectState', axis: 'discovery', value: 'revealed' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'updatePermeability', movement: true, lineOfSight: true, light: true, projectiles: true, magic: true }
          ]
        },
        close: {
          id: 'close',
          name: 'Close Secret Wall',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'open' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'closed' },
            { type: 'updatePermeability', movement: false, lineOfSight: false, light: false, projectiles: false, magic: false }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'door_vault_ancient',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.DOOR,
  name: 'Ancient Dwarven Vault Door',
  description: 'A massive 4-inch solid brass and mithril security portal with complex celestial astronomical tumblers.',
  tags: ['door', 'dwarven', 'vault', 'heavy'],
  defaultState: {
    mechanical: 'closed',
    security: 'locked',
    discovery: 'revealed',
    structural: 'intact'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: false,
    light: false,
    sound: false,
    projectiles: false,
    magic: false
  },
  defaultComponents: {
    durability: { hp: 160, maxHp: 160, armor: 14, canBeForced: false },
    lock: {
      lockType: 'dwarven_vault',
      keyTag: 'key.dwarven_vault',
      pickDifficulty: 20
    },
    interactable: {
      prompt: 'Dwarven Vault Door',
      actions: {
        open: {
          id: 'open',
          name: 'Disengage Vault Seals',
          requirements: { type: 'objectState', axis: 'security', value: 'unlocked' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'open' },
            { type: 'updatePermeability', movement: true, lineOfSight: true, light: true, projectiles: true, magic: true }
          ]
        },
        close: {
          id: 'close',
          name: 'Engage Vault Seals',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'open' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'mechanical', value: 'closed' },
            { type: 'updatePermeability', movement: false, lineOfSight: false, light: false, projectiles: false, magic: false }
          ]
        },
        unlock: {
          id: 'unlock',
          name: 'Unlock with Dwarven Vault Key',
          requirements: { type: 'hasItemTag', tag: 'key.dwarven_vault' },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'security', value: 'unlocked' }
          ]
        },
        pick_lock: {
          id: 'pick_lock',
          name: 'Pick Dwarven Tumblers',
          requirements: {
            op: 'AND',
            rules: [
              { type: 'requiredClass', classId: 'thief' },
              { type: 'minStat', stat: 'dex', value: 20 }
            ]
          },
          costs: null,
          effects: [
            { type: 'changeState', axis: 'security', value: 'unlocked' }
          ]
        }
      }
    }
  }
});

// ============================================================================
// 7. PORTAL & WAYPOINT DEFINITIONS (Fast-Travel, Rifts & Boss Extractions)
// ============================================================================

registerObjectDefinition({
  definitionId: 'portal_ancient_waypoint',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PORTAL,
  name: 'Ancient Celestial Waypoint',
  description: 'A resonant stellar monolith inscribed with astronomical cartographic coordinates connecting to the Guild Waypoint Network.',
  tags: ['portal', 'waypoint', 'celestial', 'monolith', 'fast_travel'],
  defaultState: {
    mechanical: 'active',
    security: 'unlocked',
    discovery: 'unknown',
    power: 'powered',
    structural: 'indestructible'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    traversal: {
      portalType: 'waypoint',
      networkId: 'astral_waypoints',
      endpointType: 'bi_directional',
      transitionType: 'instant',
      allowsReturn: true
    },
    interactable: {
      prompt: 'Attune Celestial Waypoint',
      actions: {
        attune: {
          id: 'attune',
          name: 'Attune Waypoint',
          requirements: null,
          costs: null,
          effects: [
            { type: 'attuneWaypoint' },
            { type: 'changeState', axis: 'discovery', value: 'revealed' }
          ]
        },
        traverse: {
          id: 'traverse',
          name: 'Travel via Waypoint Network',
          requirements: { type: 'objectState', axis: 'discovery', value: 'revealed' },
          costs: null,
          effects: [
            { type: 'traverseWaypoint' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'portal_astral_rift',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PORTAL,
  name: 'Unstable Astral Rift',
  description: 'A fluctuating dimensional fissure tearing through the vault floor. Will collapse after finite traversals.',
  tags: ['portal', 'rift', 'astral', 'unstable', 'limited_charges'],
  defaultState: {
    mechanical: 'active',
    security: 'unlocked',
    discovery: 'revealed',
    power: 'powered',
    structural: 'volatile'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    traversal: {
      portalType: 'rift',
      networkId: 'isolated_rift',
      endpointType: 'one_way',
      transitionType: 'rift_jump',
      charges: 2,
      maxCharges: 2,
      collapseOnDeplete: true
    },
    interactable: {
      prompt: 'Step into Astral Rift',
      actions: {
        traverse: {
          id: 'traverse',
          name: 'Enter Astral Rift',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'active' },
          costs: null,
          effects: [
            { type: 'traverseRift' }
          ]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'portal_boss_extraction',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PORTAL,
  name: 'Astral Sanctum Gateway',
  description: 'A triumphant golden beacon portal materialized from the defeated boss guardian\'s residual astral energy.',
  tags: ['portal', 'extraction', 'boss', 'sanctum', 'triumphant'],
  defaultState: {
    mechanical: 'active',
    security: 'unlocked',
    discovery: 'revealed',
    power: 'powered',
    structural: 'indestructible'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    traversal: {
      portalType: 'extraction',
      destination: 'guild',
      endpointType: 'one_way',
      transitionType: 'extraction'
    },
    interactable: {
      prompt: 'Ascend to Surface',
      actions: {
        traverse: {
          id: 'traverse',
          name: 'Extract to Oakhaven',
          requirements: null,
          costs: null,
          effects: [
            { type: 'extractHero', reason: 'Astral Sanctum Gateway' }
          ]
        }
      }
    }
  }
});

// =========================================================================
// Increment 8.3: Linked Mechanisms, Destructible Props & Environmental Hazards
// =========================================================================

registerObjectDefinition({
  definitionId: 'mech_wall_lever',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.MECHANISM,
  name: 'Iron Wall Lever',
  description: 'A heavy dwarven counterweight lever linked by hidden chains to nearby portcullises or secret vaults.',
  tags: ['mechanism', 'lever', 'interactive'],
  defaultState: {
    mechanical: 'idle',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    mechanism: { mechanismType: 'lever', linkedTargetIds: [] },
    interactable: {
      prompt: 'Pull Lever',
      actions: {
        pull: {
          id: 'pull',
          name: 'Pull Iron Lever',
          requirements: null,
          costs: null,
          effects: [{ type: 'toggleLinked' }]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'mech_pressure_plate',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.MECHANISM,
  name: 'Dwarven Pressure Plate',
  description: 'A recessed flagstone trigger plate that actuates linked dungeon gates when stepped on.',
  tags: ['mechanism', 'pressure_plate', 'trigger'],
  defaultState: {
    mechanical: 'idle',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    mechanism: { mechanismType: 'pressure_plate', linkedTargetIds: [] },
    interactable: {
      prompt: 'Step on Plate',
      actions: {
        trigger: {
          id: 'trigger',
          name: 'Depress Pressure Plate',
          requirements: null,
          costs: null,
          effects: [{ type: 'toggleLinked' }]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'prop_supply_crate',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PROP,
  name: 'Iron-Bound Supply Crate',
  description: 'A sturdy dwarven supply crate that blocks footsteps but can be smashed open for salvage.',
  tags: ['prop', 'destructible', 'wood', 'lootable'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    durability: { hp: 18, maxHp: 18, armor: 1, canBeForced: true },
    prop: { propType: 'crate' },
    lootable: { dropChance: 0.55, lootTableId: 'loot_crate_salvage', rolls: 1 },
    interactable: {
      prompt: 'Smash Crate',
      actions: {
        bash: {
          id: 'bash',
          name: 'Smash Supply Crate',
          requirements: null,
          costs: null,
          effects: [{ type: 'damageProp' }]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'prop_oil_barrel',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PROP,
  name: 'Volatile Oil Barrel',
  description: 'A pitch-sealed lantern-oil cask. Smashing it ruptures flammable oil across adjacent tiles.',
  tags: ['prop', 'destructible', 'volatile', 'oil'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    durability: { hp: 12, maxHp: 12, armor: 0, canBeForced: true },
    prop: { propType: 'oil_barrel', spawnsHazard: 'hazard_oil_slick' },
    lootable: null,
    interactable: {
      prompt: 'Rupture Oil Barrel',
      actions: {
        bash: {
          id: 'bash',
          name: 'Smash Oil Barrel',
          requirements: null,
          costs: null,
          effects: [{ type: 'damageProp' }]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'prop_wood_barricade',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PROP,
  name: 'Splintered Barricade',
  description: 'A hastily nailed timber barricade blocking passage while allowing ranged fire over the top.',
  tags: ['prop', 'destructible', 'cover', 'wood'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    durability: { hp: 26, maxHp: 26, armor: 2, canBeForced: true },
    prop: { propType: 'barricade' },
    interactable: {
      prompt: 'Break Barricade',
      actions: {
        bash: {
          id: 'bash',
          name: 'Break Barricade',
          requirements: null,
          costs: null,
          effects: [{ type: 'damageProp' }]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'hazard_oil_slick',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.HAZARD,
  name: 'Flammable Oil Slick',
  description: 'A viscous pool of lamp oil. Footing is treacherous, and any flame ignites it violently.',
  tags: ['hazard', 'oil', 'flammable'],
  defaultState: {
    mechanical: 'active',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    hazard: { hazardType: 'oil', damage: 0, statusId: 'weakened', statusTurns: 2, igniteDamage: 18 }
  }
});

registerObjectDefinition({
  definitionId: 'hazard_slag_vent',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.HAZARD,
  name: 'Molten Slag Vent',
  description: 'A glowing geothermal grate searing any hero or monster that steps across it.',
  tags: ['hazard', 'fire', 'molten'],
  defaultState: {
    mechanical: 'active',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'powered'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    hazard: { hazardType: 'fire', damage: 10, statusId: 'burn', statusTurns: 3 }
  }
});

registerObjectDefinition({
  definitionId: 'hazard_spore_cloud',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.HAZARD,
  name: 'Toxic Spore Cloud',
  description: 'A swirling patch of subterranean fungal spores poisoning any creature that moves through it.',
  tags: ['hazard', 'poison', 'fungal'],
  defaultState: {
    mechanical: 'active',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: true,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    hazard: { hazardType: 'poison', damage: 7, statusId: 'poison', statusTurns: 3 }
  }
});

registerObjectDefinition({
  definitionId: 'prop_wooden_barrel',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.PROP,
  name: 'Wooden Storage Barrel',
  description: 'An oak cask left behind by dwarven miners. Smashing it has a chance to uncover minor salvage or worthless junk.',
  tags: ['prop', 'destructible', 'wood', 'barrel', 'lootable'],
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    durability: { hp: 12, maxHp: 12, armor: 0, canBeForced: true },
    prop: { propType: 'wooden_barrel' },
    lootable: { dropChance: 0.35, lootTableId: 'loot_barrel_junk', rolls: 1 },
    interactable: {
      prompt: 'Smash Barrel',
      actions: {
        bash: {
          id: 'bash',
          name: 'Smash Wooden Barrel',
          requirements: null,
          costs: null,
          effects: [{ type: 'damageProp' }]
        }
      }
    }
  }
});

registerObjectDefinition({
  definitionId: 'container_dungeon_chest',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.CONTAINER,
  name: 'Gilded Vault Chest',
  description: 'A banded oak treasure chest containing subterranean coin, ore, or relics.',
  tags: ['container', 'chest', 'lootable'],
  stackable: false,
  carryable: false,
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'unpowered'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    lootable: { dropChance: 1.0, lootTableId: 'loot_dungeon_chest', rolls: 1 },
    interactable: {
      prompt: 'Open Chest',
      actions: {
        open: {
          id: 'open',
          name: 'Open Vault Chest',
          requirements: { type: 'objectState', axis: 'mechanical', value: 'closed' },
          costs: null,
          effects: [{ type: 'changeState', axis: 'mechanical', value: 'open' }]
        }
      }
    }
  }
});

// ============================================================================
// CANONICAL CONSUMABLE ITEM DEFINITIONS (AR-02.3)
// ============================================================================
registerObjectDefinition({
  definitionId: 'healing_tonic',
  category: OBJECT_CATEGORIES.ITEM,
  objectType: WORLD_OBJECT_TYPES.CONSUMABLE,
  name: 'Healing Tonic',
  description: 'Restores 45% Max HP and purges Bleed and Poison.',
  tags: ['consumable', 'potion', 'healing'],
  rarity: 'common',
  stackable: true,
  isStackable: true,
  maxStackSize: 99,
  carryable: true
});

registerObjectDefinition({
  definitionId: 'recall_scroll',
  category: OBJECT_CATEGORIES.ITEM,
  objectType: WORLD_OBJECT_TYPES.CONSUMABLE,
  name: 'Astral Recall Scroll',
  description: 'Safely extracts the hero and carried inventory to the surface.',
  tags: ['consumable', 'scroll', 'recall'],
  rarity: 'uncommon',
  stackable: true,
  isStackable: true,
  maxStackSize: 99,
  carryable: true
});

registerObjectDefinition({
  definitionId: 'mech_practice_reset',
  category: OBJECT_CATEGORIES.WORLD_OBJECT,
  objectType: WORLD_OBJECT_TYPES.MECHANISM,
  name: 'Practice Reset Station',
  description: 'Guild training console that resets practice dummies, traps, doors, cooldowns, HP, and MP.',
  tags: ['practice', 'mechanism', 'reset_station'],
  stackable: false,
  carryable: false,
  defaultState: {
    mechanical: 'closed',
    security: 'unlocked',
    discovery: 'revealed',
    structural: 'intact',
    power: 'powered'
  },
  defaultPermeability: {
    movement: false,
    lineOfSight: true,
    light: true,
    sound: true,
    projectiles: true,
    magic: true
  },
  defaultComponents: {
    interactable: {
      prompt: 'Reset Practice Hall',
      actions: {
        activate: {
          id: 'activate',
          name: 'Reset Practice Hall',
          requirements: null,
          costs: null,
          effects: []
        }
      }
    }
  }
});
