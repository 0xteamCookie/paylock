// Name and item pools for the case generator. All names are invented.
import type { EntityType } from '../../../packages/core/src/types.js';

export type Sector = 'goods' | 'contractor' | 'it' | 'prof' | 'commission' | 'rent';

export interface VendorSeed {
  name: string;
  sector: Sector;
  entity: EntityType;
  city: string;
  state: string; // state code
  domain: string;
  msme?: 'micro' | 'small' | 'medium';
}

export const STATES: Record<string, string> = {
  '03': 'Punjab', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '19': 'West Bengal',
  '24': 'Gujarat', '27': 'Maharashtra', '29': 'Karnataka', '32': 'Kerala', '33': 'Tamil Nadu', '36': 'Telangana',
};

export const DOMESTIC: VendorSeed[] = [
  { name: 'Sri Lakshmi Steel Traders', sector: 'goods', entity: 'firm', city: 'Bengaluru', state: '29', domain: 'srilakshmisteel.in', msme: 'small' },
  { name: 'Bharat Packaging Industries Pvt Ltd', sector: 'goods', entity: 'company', city: 'Pune', state: '27', domain: 'bharatpack.co.in' },
  { name: 'Kaveri Electricals', sector: 'goods', entity: 'firm', city: 'Bengaluru', state: '29', domain: 'kaverielectricals.in', msme: 'micro' },
  { name: 'Gujarat Polymers Ltd', sector: 'goods', entity: 'company', city: 'Ahmedabad', state: '24', domain: 'gujaratpolymers.com' },
  { name: 'Deccan Office Supplies', sector: 'goods', entity: 'firm', city: 'Hyderabad', state: '36', domain: 'deccanoffice.in', msme: 'micro' },
  { name: 'Anand Fasteners and Tools', sector: 'goods', entity: 'firm', city: 'Chennai', state: '33', domain: 'anandfasteners.in', msme: 'small' },
  { name: 'Mehta Chemicals Pvt Ltd', sector: 'goods', entity: 'company', city: 'Mumbai', state: '27', domain: 'mehtachem.com', msme: 'medium' },
  { name: 'Ganga Textiles Mills', sector: 'goods', entity: 'firm', city: 'Kolkata', state: '19', domain: 'gangatextiles.in' },
  { name: 'Nandi Hardware and Paints', sector: 'goods', entity: 'firm', city: 'Mysuru', state: '29', domain: 'nandihardware.in', msme: 'micro' },
  { name: 'Rajputana Cables Ltd', sector: 'goods', entity: 'company', city: 'Jaipur', state: '08', domain: 'rajputanacables.co.in' },
  { name: 'Shree Ganesh Civil Works', sector: 'contractor', entity: 'firm', city: 'Bengaluru', state: '29', domain: 'shreeganeshcivil.in', msme: 'small' },
  { name: 'Patel Transport Co', sector: 'contractor', entity: 'firm', city: 'Surat', state: '24', domain: 'pateltransport.in', msme: 'small' },
  { name: 'Ramesh Kumar Housekeeping', sector: 'contractor', entity: 'individual', city: 'Bengaluru', state: '29', domain: 'rkhousekeeping.in', msme: 'micro' },
  { name: 'Metro Interiors and Fitouts', sector: 'contractor', entity: 'company', city: 'Gurugram', state: '06', domain: 'metrointeriors.co.in' },
  { name: 'Suresh Electrical Contractors', sector: 'contractor', entity: 'individual', city: 'Chennai', state: '33', domain: 'sureshelectrical.in', msme: 'micro' },
  { name: 'Orchid Software Solutions Pvt Ltd', sector: 'it', entity: 'company', city: 'Bengaluru', state: '29', domain: 'orchidsoft.com' },
  { name: 'Pixel Bridge Technologies', sector: 'it', entity: 'company', city: 'Hyderabad', state: '36', domain: 'pixelbridge.io' },
  { name: 'Cloudnine Hosting Services', sector: 'it', entity: 'firm', city: 'Pune', state: '27', domain: 'cloudninehosting.in' },
  { name: 'Quantum Data Systems Pvt Ltd', sector: 'it', entity: 'company', city: 'Noida', state: '09', domain: 'quantumdata.co.in' },
  { name: 'Iyer and Associates Chartered Accountants', sector: 'prof', entity: 'firm', city: 'Chennai', state: '33', domain: 'iyerassociates.in' },
  { name: 'Dr Meera Nair Consulting', sector: 'prof', entity: 'individual', city: 'Kochi', state: '32', domain: 'meeranair.in' },
  { name: 'Kulkarni Legal Advisors', sector: 'prof', entity: 'firm', city: 'Pune', state: '27', domain: 'kulkarnilegal.in' },
  { name: 'Verma Design Studio', sector: 'prof', entity: 'individual', city: 'New Delhi', state: '07', domain: 'vermadesign.in' },
  { name: 'Sunrise Sales Agency', sector: 'commission', entity: 'firm', city: 'Bengaluru', state: '29', domain: 'sunrisesales.in' },
  { name: 'Joshi Commission Agents', sector: 'commission', entity: 'individual', city: 'Nagpur', state: '27', domain: 'joshiagents.in' },
  { name: 'Hegde Properties', sector: 'rent', entity: 'individual', city: 'Bengaluru', state: '29', domain: 'hegdeproperties.in' },
  { name: 'Lakeview Estates LLP', sector: 'rent', entity: 'firm', city: 'Bengaluru', state: '29', domain: 'lakeviewestates.in' },
  { name: 'Prakash Warehousing', sector: 'rent', entity: 'huf', city: 'Hosur', state: '33', domain: 'prakashwarehousing.in' },
];

export interface ForeignSeed {
  name: string;
  address: string;
  domain: string;
}

export const FOREIGN: ForeignSeed[] = [
  { name: 'Northbridge Cloud Services Ltd', address: '14 Castle Row, Leeds LS1 4AB, United Kingdom', domain: 'northbridgecloud.co.uk' },
  { name: 'Thames Valley Analytics Ltd', address: '2 Abbey Court, Reading RG1 3EE, United Kingdom', domain: 'tvanalytics.co.uk' },
  { name: 'Pennine Design Studio Ltd', address: '9 Mill Lane, Sheffield S1 2GG, United Kingdom', domain: 'penninedesign.co.uk' },
];

export const BUYERS = [
  { name: 'Kaveri Home Appliances Pvt Ltd', state: '29', city: 'Bengaluru', address: '45 Industrial Layout, Peenya, Bengaluru 560058', domain: 'kaverihome.in' },
  { name: 'Sahyadri Foods Pvt Ltd', state: '27', city: 'Pune', address: 'Plot 12, MIDC Bhosari, Pune 411026', domain: 'sahyadrifoods.in' },
  { name: 'Coromandel Auto Components Ltd', state: '33', city: 'Chennai', address: '88 Ambattur Estate, Chennai 600058', domain: 'coromandelauto.co.in' },
] as const;

export const ITEMS: Record<Sector, { desc: string; code: string }[]> = {
  goods: [
    { desc: 'MS flat bars 40x6 mm', code: '7214' },
    { desc: 'Corrugated carton boxes 5-ply', code: '4819' },
    { desc: 'Copper wire 2.5 sq mm, 90 m coil', code: '8544' },
    { desc: 'Polypropylene granules', code: '3902' },
    { desc: 'A4 copier paper 75 gsm', code: '4802' },
    { desc: 'Hex bolts and nuts M10 assorted', code: '7318' },
    { desc: 'Industrial adhesive 20 kg drum', code: '3506' },
    { desc: 'Cotton fabric rolls', code: '5208' },
  ],
  contractor: [
    { desc: 'Civil repair work, stores block', code: '9954' },
    { desc: 'Inter-city goods transport, 6 trips', code: '9965' },
    { desc: 'Housekeeping and facility services, month', code: '9985' },
    { desc: 'Office partition and fit-out work', code: '9954' },
    { desc: 'Electrical wiring and panel work', code: '9954' },
  ],
  it: [
    { desc: 'Application support and maintenance, month', code: '9983' },
    { desc: 'Cloud hosting and backup, quarter', code: '9983' },
    { desc: 'Custom module development, 120 hours', code: '9983' },
    { desc: 'Data migration services', code: '9983' },
  ],
  prof: [
    { desc: 'Statutory audit fee, half year', code: '9982' },
    { desc: 'Legal retainer, month', code: '9982' },
    { desc: 'Product design consultation', code: '9983' },
    { desc: 'Tax advisory services', code: '9982' },
  ],
  commission: [
    { desc: 'Sales commission, distributor network', code: '9961' },
    { desc: 'Sales agency commission, month', code: '9961' },
  ],
  rent: [
    { desc: 'Warehouse rent, month', code: '9972' },
    { desc: 'Office premises rent, month', code: '9972' },
  ],
};

export const SECTION_BY_SECTOR: Record<Sector, string> = {
  goods: 'NONE',
  contractor: '194C',
  it: '194J-TECH',
  prof: '194J-PROF',
  commission: '194H',
  rent: '194I-LAND',
};

export const CONTACTS = ['Anil', 'Priya', 'Rohit', 'Sunita', 'Vikram', 'Deepa', 'Manoj', 'Kavitha', 'Arjun', 'Neha'];
