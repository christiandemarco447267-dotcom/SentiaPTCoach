// Sentia's curated list of liquid US stocks and ETFs for the stock filters (Dec 29, 2026).
//
// The static fields here (sector, a plain-language "what they sell" line) are Sentia's own labels so the
// filters work even when the market-data service is down. Real company data from the Sentia API
// (GET /universe → Finnhub company profile + basic financials: name, industry, market cap, dividend
// yield) overrides them where present. Market cap and dividend are never guessed: a stock without real
// data shows "—" for them and is left out of the size / dividend filters.
//
// Keep the symbol list in sync with worker/src/universe.json (a unit test checks it).
import type { Sector } from "./sectors";

export type UniverseKind = "stock" | "etf";

export type UniverseEntry = {
  symbol: string;
  name: string;
  kind: UniverseKind;
  /** GICS-style sector (broad funds use the Sentia buckets). */
  sector: Sector;
  /** What the company sells (or what the fund holds), in plain words, for the "what they sell" search. */
  sells: string;
};

const S = (symbol: string, name: string, sector: Sector, sells: string): UniverseEntry => ({ symbol, name, kind: "stock", sector, sells });
const E = (symbol: string, name: string, sector: Sector, sells: string): UniverseEntry => ({ symbol, name, kind: "etf", sector, sells });

export const UNIVERSE: readonly UniverseEntry[] = [
  // Technology
  S("AAPL", "Apple Inc.", "Technology", "iPhone, Mac, iPad, wearables, App Store and services"),
  S("MSFT", "Microsoft Corporation", "Technology", "Windows, Office, Azure cloud, Xbox, LinkedIn"),
  S("NVDA", "NVIDIA Corporation", "Technology", "graphics chips (GPUs), AI data-center chips"),
  S("AVGO", "Broadcom Inc.", "Technology", "networking and custom chips, infrastructure software"),
  S("ORCL", "Oracle Corporation", "Technology", "databases, business software, cloud computing"),
  S("CRM", "Salesforce, Inc.", "Technology", "customer-relationship (CRM) software, Slack"),
  S("ADBE", "Adobe Inc.", "Technology", "Photoshop, PDF and creative software"),
  S("AMD", "Advanced Micro Devices, Inc.", "Technology", "computer processors (CPUs), graphics and AI chips"),
  S("CSCO", "Cisco Systems, Inc.", "Technology", "network routers and switches, security software"),
  S("IBM", "International Business Machines Corporation", "Technology", "IT consulting, hybrid cloud software, mainframes"),
  S("INTC", "Intel Corporation", "Technology", "computer processors (CPUs), chip factories"),
  S("QCOM", "Qualcomm Incorporated", "Technology", "smartphone chips, 5G modems, wireless patents"),
  S("TXN", "Texas Instruments Incorporated", "Technology", "analog and embedded chips for cars and factories"),
  S("MU", "Micron Technology, Inc.", "Technology", "memory chips (DRAM, flash storage)"),
  S("NOW", "ServiceNow, Inc.", "Technology", "workflow and IT service software"),
  S("PLTR", "Palantir Technologies Inc.", "Technology", "data analytics and AI software for governments and companies"),
  S("INTU", "Intuit Inc.", "Technology", "TurboTax, QuickBooks, Credit Karma"),
  // Communication Services
  S("GOOGL", "Alphabet Inc. (Class A)", "Communication Services", "Google search ads, YouTube, Android, Google Cloud"),
  S("META", "Meta Platforms, Inc.", "Communication Services", "Facebook, Instagram, WhatsApp ads, VR headsets"),
  S("NFLX", "Netflix, Inc.", "Communication Services", "streaming TV and movies subscriptions"),
  S("DIS", "The Walt Disney Company", "Communication Services", "theme parks, movies, Disney+ streaming, ESPN"),
  S("T", "AT&T Inc.", "Communication Services", "wireless phone plans, fiber internet"),
  S("VZ", "Verizon Communications Inc.", "Communication Services", "wireless phone plans, home internet"),
  S("CMCSA", "Comcast Corporation", "Communication Services", "cable internet, NBC, Peacock, Universal theme parks"),
  S("TMUS", "T-Mobile US, Inc.", "Communication Services", "wireless phone plans, 5G home internet"),
  S("CHTR", "Charter Communications, Inc.", "Communication Services", "cable internet and TV (Spectrum)"),
  // Consumer Discretionary
  S("AMZN", "Amazon.com, Inc.", "Consumer Discretionary", "online shopping, AWS cloud, Prime, ads"),
  S("TSLA", "Tesla, Inc.", "Consumer Discretionary", "electric cars, batteries, solar"),
  S("HD", "The Home Depot, Inc.", "Consumer Discretionary", "home improvement stores, tools, lumber"),
  S("MCD", "McDonald's Corporation", "Consumer Discretionary", "fast-food restaurants (franchises)"),
  S("NKE", "NIKE, Inc.", "Consumer Discretionary", "sneakers, sportswear"),
  S("SBUX", "Starbucks Corporation", "Consumer Discretionary", "coffee shops, packaged coffee"),
  S("LOW", "Lowe's Companies, Inc.", "Consumer Discretionary", "home improvement stores, appliances"),
  S("BKNG", "Booking Holdings Inc.", "Consumer Discretionary", "online travel bookings (Booking.com, Priceline)"),
  S("F", "Ford Motor Company", "Consumer Discretionary", "cars, pickup trucks, electric vehicles"),
  S("GM", "General Motors Company", "Consumer Discretionary", "cars, trucks, SUVs, electric vehicles"),
  S("CMG", "Chipotle Mexican Grill, Inc.", "Consumer Discretionary", "fast-casual restaurants, burritos"),
  S("TJX", "The TJX Companies, Inc.", "Consumer Discretionary", "off-price clothing and home stores (T.J. Maxx, Marshalls)"),
  // Consumer Staples
  S("WMT", "Walmart Inc.", "Consumer Staples", "discount stores, groceries, online shopping"),
  S("COST", "Costco Wholesale Corporation", "Consumer Staples", "membership warehouse stores, groceries"),
  S("PG", "The Procter & Gamble Company", "Consumer Staples", "household products: Tide, Pampers, Gillette"),
  S("KO", "The Coca-Cola Company", "Consumer Staples", "soft drinks, juices, bottled water"),
  S("PEP", "PepsiCo, Inc.", "Consumer Staples", "soft drinks and snacks (Frito-Lay, Gatorade)"),
  S("PM", "Philip Morris International Inc.", "Consumer Staples", "cigarettes and smoke-free tobacco"),
  S("MO", "Altria Group, Inc.", "Consumer Staples", "cigarettes and tobacco in the US"),
  S("MDLZ", "Mondelez International, Inc.", "Consumer Staples", "snacks: Oreo cookies, chocolate, crackers"),
  S("CL", "Colgate-Palmolive Company", "Consumer Staples", "toothpaste, soap, pet food"),
  S("KR", "The Kroger Co.", "Consumer Staples", "supermarkets, groceries, pharmacies"),
  // Financials
  S("JPM", "JPMorgan Chase & Co.", "Financials", "banking, credit cards, investment banking"),
  S("BAC", "Bank of America Corporation", "Financials", "banking, credit cards, wealth management"),
  S("WFC", "Wells Fargo & Company", "Financials", "banking, mortgages, loans"),
  S("C", "Citigroup Inc.", "Financials", "global banking, credit cards"),
  S("GS", "The Goldman Sachs Group, Inc.", "Financials", "investment banking, trading, asset management"),
  S("MS", "Morgan Stanley", "Financials", "wealth management, investment banking"),
  S("V", "Visa Inc.", "Financials", "card payment network"),
  S("MA", "Mastercard Incorporated", "Financials", "card payment network"),
  S("AXP", "American Express Company", "Financials", "credit and charge cards, payments"),
  S("BRK.B", "Berkshire Hathaway Inc. (Class B)", "Financials", "insurance (GEICO), railroad, utilities, many businesses"),
  S("SCHW", "The Charles Schwab Corporation", "Financials", "brokerage accounts, banking, asset management"),
  S("BLK", "BlackRock, Inc.", "Financials", "asset management, iShares ETFs"),
  S("PYPL", "PayPal Holdings, Inc.", "Financials", "online payments, Venmo"),
  // Health Care
  S("LLY", "Eli Lilly and Company", "Health Care", "medicines for diabetes, obesity, cancer"),
  S("UNH", "UnitedHealth Group Incorporated", "Health Care", "health insurance, clinics, pharmacy services"),
  S("JNJ", "Johnson & Johnson", "Health Care", "prescription medicines, medical devices"),
  S("ABBV", "AbbVie Inc.", "Health Care", "medicines for immune diseases and cancer, Botox"),
  S("MRK", "Merck & Co., Inc.", "Health Care", "prescription medicines, vaccines, animal health"),
  S("PFE", "Pfizer Inc.", "Health Care", "prescription medicines, vaccines"),
  S("TMO", "Thermo Fisher Scientific Inc.", "Health Care", "lab equipment, research supplies"),
  S("ABT", "Abbott Laboratories", "Health Care", "medical devices, diagnostic tests, nutrition"),
  S("ISRG", "Intuitive Surgical, Inc.", "Health Care", "surgical robots (da Vinci)"),
  S("AMGN", "Amgen Inc.", "Health Care", "biotech medicines"),
  S("CVS", "CVS Health Corporation", "Health Care", "pharmacies, health insurance (Aetna)"),
  // Energy
  S("XOM", "Exxon Mobil Corporation", "Energy", "oil and gas production, refining, chemicals"),
  S("CVX", "Chevron Corporation", "Energy", "oil and gas production, refining, gas stations"),
  S("COP", "ConocoPhillips", "Energy", "oil and gas production"),
  S("EOG", "EOG Resources, Inc.", "Energy", "oil and gas production"),
  S("SLB", "SLB N.V.", "Energy", "oilfield services and equipment"),
  S("OXY", "Occidental Petroleum Corporation", "Energy", "oil and gas production, chemicals"),
  S("KMI", "Kinder Morgan, Inc.", "Energy", "natural gas pipelines and storage"),
  S("PSX", "Phillips 66", "Energy", "oil refining, fuel, pipelines"),
  // Industrials
  S("GE", "GE Aerospace", "Industrials", "jet engines, aircraft parts"),
  S("CAT", "Caterpillar Inc.", "Industrials", "construction and mining machinery, engines"),
  S("RTX", "RTX Corporation", "Industrials", "aircraft engines, defense systems, missiles"),
  S("HON", "Honeywell International Inc.", "Industrials", "aerospace parts, building controls, industrial tech"),
  S("UNP", "Union Pacific Corporation", "Industrials", "freight railroad"),
  S("UPS", "United Parcel Service, Inc.", "Industrials", "package delivery, shipping"),
  S("BA", "The Boeing Company", "Industrials", "commercial airplanes, defense aircraft"),
  S("LMT", "Lockheed Martin Corporation", "Industrials", "fighter jets, missiles, defense systems"),
  S("DE", "Deere & Company", "Industrials", "farm and construction equipment (John Deere)"),
  S("DAL", "Delta Air Lines, Inc.", "Industrials", "passenger airline"),
  S("WM", "Waste Management, Inc.", "Industrials", "trash collection, recycling, landfills"),
  // Materials
  S("LIN", "Linde plc", "Materials", "industrial gases (oxygen, hydrogen)"),
  S("SHW", "The Sherwin-Williams Company", "Materials", "paint and coatings"),
  S("APD", "Air Products and Chemicals, Inc.", "Materials", "industrial gases"),
  S("FCX", "Freeport-McMoRan Inc.", "Materials", "copper and gold mining"),
  S("NEM", "Newmont Corporation", "Materials", "gold mining"),
  S("NUE", "Nucor Corporation", "Materials", "steel"),
  S("ECL", "Ecolab Inc.", "Materials", "cleaning, sanitation and water treatment"),
  S("DOW", "Dow Inc.", "Materials", "chemicals and plastics"),
  // Utilities
  S("NEE", "NextEra Energy, Inc.", "Utilities", "electricity, wind and solar power"),
  S("DUK", "Duke Energy Corporation", "Utilities", "electricity and natural gas for homes and businesses"),
  S("SO", "The Southern Company", "Utilities", "electricity and natural gas"),
  S("D", "Dominion Energy, Inc.", "Utilities", "electricity and natural gas"),
  S("AEP", "American Electric Power Company, Inc.", "Utilities", "electricity transmission and power"),
  S("EXC", "Exelon Corporation", "Utilities", "electricity delivery"),
  S("SRE", "Sempra", "Utilities", "natural gas and electricity, LNG export"),
  // Real Estate
  S("PLD", "Prologis, Inc.", "Real Estate", "warehouses and logistics buildings"),
  S("AMT", "American Tower Corporation", "Real Estate", "cell phone towers"),
  S("EQIX", "Equinix, Inc.", "Real Estate", "data centers"),
  S("DLR", "Digital Realty Trust, Inc.", "Real Estate", "data centers"),
  S("O", "Realty Income Corporation", "Real Estate", "rented store buildings (monthly dividends)"),
  S("SPG", "Simon Property Group, Inc.", "Real Estate", "shopping malls and outlets"),
  S("PSA", "Public Storage", "Real Estate", "self-storage units"),
  S("WELL", "Welltower Inc.", "Real Estate", "senior housing, medical office buildings"),
  // ETFs: broad market, international, bonds
  E("SPY", "SPDR S&P 500 ETF Trust", "US Broad Market", "the 500 large US companies in the S&P 500"),
  E("VOO", "Vanguard S&P 500 ETF", "US Broad Market", "the 500 large US companies in the S&P 500"),
  E("VTI", "Vanguard Total Stock Market ETF", "US Broad Market", "the whole US stock market"),
  E("QQQ", "Invesco QQQ Trust", "Technology", "the 100 largest Nasdaq companies, tech-heavy"),
  E("DIA", "SPDR Dow Jones Industrial Average ETF", "US Broad Market", "the 30 Dow Jones companies"),
  E("IWM", "iShares Russell 2000 ETF", "US Broad Market", "2,000 small US companies"),
  E("SCHD", "Schwab US Dividend Equity ETF", "US Broad Market", "US companies that pay steady dividends"),
  E("VXUS", "Vanguard Total International Stock ETF", "International", "stocks outside the US"),
  E("BND", "Vanguard Total Bond Market ETF", "Bonds", "US government and company bonds"),
  // ETFs: the 11 S&P 500 sector funds
  E("XLK", "Technology Select Sector SPDR Fund", "Technology", "S&P 500 technology companies"),
  E("XLC", "Communication Services Select Sector SPDR Fund", "Communication Services", "S&P 500 communication services companies"),
  E("XLY", "Consumer Discretionary Select Sector SPDR Fund", "Consumer Discretionary", "S&P 500 consumer discretionary companies"),
  E("XLP", "Consumer Staples Select Sector SPDR Fund", "Consumer Staples", "S&P 500 consumer staples companies"),
  E("XLF", "Financial Select Sector SPDR Fund", "Financials", "S&P 500 banks, insurers and payment companies"),
  E("XLV", "Health Care Select Sector SPDR Fund", "Health Care", "S&P 500 health care companies"),
  E("XLE", "Energy Select Sector SPDR Fund", "Energy", "S&P 500 oil and gas companies"),
  E("XLI", "Industrial Select Sector SPDR Fund", "Industrials", "S&P 500 industrial companies"),
  E("XLB", "Materials Select Sector SPDR Fund", "Materials", "S&P 500 materials companies"),
  E("XLU", "Utilities Select Sector SPDR Fund", "Utilities", "S&P 500 utility companies"),
  E("XLRE", "Real Estate Select Sector SPDR Fund", "Real Estate", "S&P 500 real estate companies (REITs)"),
];

export const UNIVERSE_SYMBOLS: readonly string[] = UNIVERSE.map((e) => e.symbol);

const BY_SYMBOL = new Map(UNIVERSE.map((e) => [e.symbol, e]));

export function universeEntry(symbol: string): UniverseEntry | undefined {
  return BY_SYMBOL.get(symbol.trim().toUpperCase());
}
