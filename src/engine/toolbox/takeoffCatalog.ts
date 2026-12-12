import type { CustomTool } from "../settings/schema";

/**
 * Preconfigured estimator takeoff tools — measurement presets grouped by trade.
 *
 * Each entry is a {@link CustomTool} whose `baseTool` is a measurement tool
 * (`multilength` for linear runs, `area` for surfaces, `count` for devices) and
 * whose `subject` pre-tags every markup it draws, so an estimator picks the item,
 * draws the runs, and the quantities roll up per-trade in the Markups List.
 *
 * Applying a preset also pushes its `style` into the shared measurement
 * appearance (`toolDefaults.measure`) so the drawn takeoff reads in the trade
 * colour. Line width scales with pipe/conduit size for quick visual scanning.
 *
 * These are read-only starter tools (like {@link DEFAULT_TOOLS}); copy one into
 * My Tools to customise, or use it as a template for job-specific items.
 */

export interface TakeoffGroup {
  /** Stable id used for section keys (`tko-<group>`) + show/hide settings. */
  group: string;
  label: string;
  tools: readonly CustomTool[];
}

const RED = "#e53935"; // electrical / hot
const BLUE = "#1e88e5"; // cold water / supply
const GREEN = "#43a047"; // mechanical / vent
const BROWN = "#6d4c41"; // waste / drainage
const ORANGE = "#fb8c00"; // refrigerant / special
const SLATE = "#607d8b"; // generic / neutral
const PURPLE = "#8e24aa"; // low voltage / data
const GRAY = "#757575"; // concrete
const TAN = "#a1887f"; // siding
const AMBER = "#ffb300"; // insulation
const STEEL = "#546e7a"; // flashings
const TEAL = "#00897b"; // security / AV devices

/** A linear-run takeoff (Multi-Length) preset. */
function run(
  id: string,
  name: string,
  color: string,
  width: number,
  lineStyle: "solid" | "dashed" | "dotted" = "solid",
): CustomTool {
  return {
    id,
    name,
    baseTool: "multilength",
    subject: name,
    style: { strokeColor: color, strokeWidth: width, lineStyle },
  };
}

/** A linear run with a material width (depth) → Wall Area = length × depth.
 *  `depth` is in the display length unit (feet imperial / metres metric). */
function runWidth(id: string, name: string, color: string, width: number, depth: number): CustomTool {
  return {
    id,
    name,
    baseTool: "multilength",
    subject: name,
    depth,
    style: { strokeColor: color, strokeWidth: width, lineStyle: "solid" },
  };
}

/** An area takeoff preset. */
function area(id: string, name: string, color: string): CustomTool {
  return {
    id,
    name,
    baseTool: "area",
    subject: name,
    style: { strokeColor: color, strokeWidth: 2, fillColor: color, fillOpacity: 0.15 },
  };
}

/** A count takeoff preset (one markup + running total per click). */
function count(id: string, name: string, color: string): CustomTool {
  return { id, name, baseTool: "count", subject: name, style: { strokeColor: color, strokeWidth: 2 } };
}

export const TAKEOFF_GROUPS: readonly TakeoffGroup[] = [
  {
    group: "electrical",
    label: "Electrical Takeoff",
    tools: [
      run("tko-elec-emt-050", '1/2" EMT Conduit', RED, 1.5),
      run("tko-elec-emt-075", '3/4" EMT Conduit', RED, 2),
      run("tko-elec-emt-100", '1" EMT Conduit', RED, 2.5),
      run("tko-elec-emt-125", '1-1/4" EMT Conduit', RED, 3),
      run("tko-elec-emt-200", '2" EMT Conduit', RED, 3.5),
      run("tko-elec-homerun", "Homerun / Wire", RED, 1.5, "dashed"),
      count("tko-elec-recept", "Receptacle", RED),
      count("tko-elec-fixture", "Light Fixture", RED),
    ],
  },
  {
    group: "plumbing",
    label: "Plumbing Takeoff",
    tools: [
      run("tko-plmb-cw-050", '1/2" Cold Water', BLUE, 1.5),
      run("tko-plmb-cw-075", '3/4" Cold Water', BLUE, 2),
      run("tko-plmb-hw-050", '1/2" Hot Water', RED, 1.5),
      run("tko-plmb-hw-075", '3/4" Hot Water', RED, 2),
      run("tko-plmb-waste-2", '2" Waste', BROWN, 3),
      run("tko-plmb-waste-4", '4" Waste', BROWN, 4),
      run("tko-plmb-vent-2", '2" Vent', GREEN, 1.5, "dashed"),
      count("tko-plmb-fixture", "Plumbing Fixture", BLUE),
    ],
  },
  {
    group: "mechanical",
    label: "Mechanical / HVAC Takeoff",
    tools: [
      run("tko-mech-supply", "Supply Duct", GREEN, 3),
      run("tko-mech-return", "Return Duct", GREEN, 3, "dashed"),
      run("tko-mech-round", "Round Duct", GREEN, 2),
      run("tko-mech-refrig", "Refrigerant Line", ORANGE, 1.5),
      count("tko-mech-diffuser", "Supply Diffuser", GREEN),
      count("tko-mech-grille", "Return Grille", GREEN),
      count("tko-mech-tstat", "Thermostat", GREEN),
      count("tko-mech-equip", "Equipment (RTU/AHU)", GREEN),
    ],
  },
  {
    group: "lowvoltage",
    label: "Low Voltage Takeoff",
    tools: [
      run("tko-lv-cat6", "Cat6 Data Cable", PURPLE, 1.5),
      run("tko-lv-coax", "Coax (CATV)", PURPLE, 1.5),
      run("tko-lv-fiber", "Fiber Optic", PURPLE, 1.5, "dashed"),
      count("tko-lv-outlet", "Data Outlet", PURPLE),
      count("tko-lv-cardreader", "Card Reader", PURPLE),
      count("tko-lv-camera", "Security Camera", PURPLE),
      count("tko-lv-speaker", "Speaker", PURPLE),
    ],
  },
  {
    // Counts for the Technology / AV symbol group — the device-by-device detail
    // an integrator bids, where Low Voltage above stays at the rough-in level.
    group: "security",
    label: "Security / AV Takeoff",
    tools: [
      count("tko-sec-camera-dome", "Camera — Dome", TEAL),
      count("tko-sec-camera-bullet", "Camera — Bullet", TEAL),
      count("tko-sec-camera-ptz", "Camera — PTZ", TEAL),
      count("tko-sec-cardreader", "Card Reader", TEAL),
      count("tko-sec-doorcontact", "Door Contact", TEAL),
      count("tko-sec-maglock", "Electric Lock / Strike", TEAL),
      count("tko-sec-rex", "Request-to-Exit", TEAL),
      count("tko-sec-motion", "Motion Detector", TEAL),
      count("tko-sec-intercom", "Intercom Station", TEAL),
      count("tko-sec-ap", "Wireless Access Point", TEAL),
      count("tko-sec-display", "Display / Monitor", TEAL),
      count("tko-sec-speaker", "Ceiling Speaker", TEAL),
      count("tko-sec-projector", "Projector", TEAL),
      count("tko-sec-rack", "AV / Network Rack", TEAL),
      run("tko-sec-conduit", "Security Conduit", TEAL, 1.5, "dashed"),
    ],
  },
  {
    group: "materials",
    label: "Materials Takeoff",
    tools: [
      area("tko-mat-concrete", "Concrete", GRAY),
      area("tko-mat-siding", "Exterior Siding", TAN),
      area("tko-mat-insulation", "Insulation", AMBER),
      // Flashings: a linear run with a 1'-0" default material width (Wall Area
      // = length × width); adjust the width per job in the Measurements panel.
      runWidth("tko-mat-flashing", "Flashing", STEEL, 2, 1),
    ],
  },
  {
    group: "finishes",
    label: "Finishes Takeoff",
    tools: [
      area("tko-fin-paint", "Paint", "#26a69a"),
      area("tko-fin-floor", "Flooring", TAN),
      area("tko-fin-ceiling", "Ceiling (ACT)", SLATE),
      area("tko-fin-gwb", "Gypsum Board", "#90a4ae"),
      run("tko-fin-base", "Wall Base", BROWN, 2),
      count("tko-fin-door", "Door", BROWN),
    ],
  },
  {
    group: "sitework",
    label: "Sitework Takeoff",
    tools: [
      area("tko-site-asphalt", "Asphalt Paving", "#455a64"),
      area("tko-site-excav", "Excavation", BROWN),
      area("tko-site-landscape", "Landscape", GREEN),
      run("tko-site-curb", "Concrete Curb", GRAY, 3),
      run("tko-site-stripe", "Pavement Striping", "#fdd835", 2, "dashed"),
      run("tko-site-fence", "Fence", STEEL, 2),
    ],
  },
  {
    group: "roofing",
    label: "Roofing Takeoff",
    tools: [
      area("tko-roof-membrane", "Membrane Roofing", "#5c6bc0"),
      area("tko-roof-shingle", "Shingle Roofing", BROWN),
      run("tko-roof-ridge", "Ridge / Hip", STEEL, 2),
      run("tko-roof-eave", "Eave / Gutter", SLATE, 2),
      count("tko-roof-drain", "Roof Drain", BLUE),
      count("tko-roof-vent", "Roof Vent / Curb", SLATE),
    ],
  },
  {
    group: "openings",
    label: "Doors / Openings Takeoff",
    tools: [
      count("tko-open-door-sgl", "Single Door", BROWN),
      count("tko-open-door-dbl", "Double Door", BROWN),
      count("tko-open-overhead", "Overhead Door", STEEL),
      count("tko-open-window", "Window", BLUE),
      count("tko-open-storefront", "Storefront", "#26a69a"),
      count("tko-open-hardware", "Hardware Set", GRAY),
    ],
  },
  {
    group: "interiors",
    label: "Interiors Takeoff",
    tools: [
      run("tko-int-partition", "Partition", SLATE, 3),
      area("tko-int-carpet", "Carpet", "#8d6e63"),
      area("tko-int-resilient", "Resilient Flooring", "#78909c"),
      area("tko-int-tile", "Ceramic Tile", "#26c6da"),
      run("tko-int-casework", "Casework (LF)", "#a1887f", 3),
      count("tko-int-millwork", "Millwork Item", "#a1887f"),
    ],
  },
  {
    group: "generic",
    label: "Generic Takeoff",
    tools: [
      run("tko-gen-linear", "Linear Run", SLATE, 2),
      run("tko-gen-wall", "Wall", SLATE, 3),
      area("tko-gen-area", "Area", SLATE),
      count("tko-gen-count", "Count", SLATE),
    ],
  },
];

/** Flat list of every preconfigured takeoff tool (all groups). */
export const TAKEOFF_TOOLS: readonly CustomTool[] = TAKEOFF_GROUPS.flatMap((g) => g.tools);
