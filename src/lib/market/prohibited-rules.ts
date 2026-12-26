// The words that put a listing in front of a reviewer with a note. Advice only: nothing here rejects, hides or
// blocks a listing. A match means "look at this", and the reviewer decides.
//
// Writing a rule:
// - `keywords` are lowercase words or phrases. prohibited-match.ts reads whole words only, takes plurals, and treats
//   "knock-off" and "knock off" as the same, so write the singular with spaces.
// - Use a single word only when it nearly always means the banned thing. "gun" is fine with its `allow` list.
//   "ivory" isn't, because it's mostly a color, so those keywords are phrases like "elephant ivory".
// - `allow` holds ordinary phrases with a keyword inside them ("glue gun"). A match inside one is ignored.
// - `requiresCredentialKind` only tells the reviewer what to look for. What a category really demands is set on the
//   category itself (credential-rules.ts).
// Bump RULE_LIST_VERSION in prohibited-policy.ts after any change.
import type { CredentialKind } from "./credential-rules";
import type { PolicyCategoryId, Severity } from "./prohibited-policy";

export interface ProhibitedRule {
  /** Stable: it's what the audit log keeps. Never reuse one for something else. */
  id: string;
  category: PolicyCategoryId;
  severity: Severity;
  /** Plain words, shown to admins and fit for a seller to read. */
  label: string;
  keywords: readonly string[];
  allow?: readonly string[];
  requiresCredentialKind?: CredentialKind;
  /** What the reviewer should check. */
  notes: string;
}

export const PROHIBITED_RULES: readonly ProhibitedRule[] = [
  // ---- weapons
  {
    id: "weapons.firearms", category: "weapons", severity: "PROHIBITED", label: "Guns and gun parts",
    keywords: ["gun", "firearm", "handgun", "pistol", "shotgun", "rifle", "revolver", "glock", "ar 15", "ar15", "ak 47", "ak47", "gun part", "ghost gun", "80 lower", "80 percent lower", "lower receiver", "silencer", "high capacity magazine", "bump stock", "auto sear", "gunsmith"],
    allow: [
      "glue gun", "nail gun", "heat gun", "spray gun", "staple gun", "caulk gun", "caulking gun", "massage gun", "tattoo gun", "price gun", "tagging gun", "label gun", "grease gun", "foam gun", "paint gun", "brad gun", "radar gun", "solder gun", "soldering gun", "bb gun", "pellet gun", "airsoft gun", "stun gun", "water gun", "squirt gun", "bubble gun", "nerf gun", "toy gun", "rubber band gun", "tufting gun", "embroidery gun", "temperature gun",
      "gun metal", "gun safe", "gun rack", "gun cabinet", "top gun", "water pistol", "pistol grip", "rifle paper", "shotgun house", "exhaust silencer", "no gun",
    ],
    notes: "Tools, toys and gun safes are fine. Real guns, parts, kits and printed-gun files are not.",
  },
  {
    id: "weapons.ammunition", category: "weapons", severity: "PROHIBITED", label: "Ammunition",
    keywords: ["ammunition", "ammo", "hollow point", "live bullet", "live round", "bullets for sale", "smokeless powder"],
    allow: ["ammo can", "ammo box", "ammo crate"],
    notes: "Jewelry from spent, inert casings is fine. Anything live is not.",
  },
  {
    id: "weapons.explosives", category: "weapons", severity: "PROHIBITED", label: "Explosives",
    keywords: ["explosive", "stick of dynamite", "grenade", "pipe bomb", "blasting cap", "detonator", "tannerite", "molotov"],
    allow: ["explosive growth", "explosive flavor", "explosive energy", "explosive power", "explosive speed", "explosive color", "explosive workout", "explosive training", "non explosive"],
    notes: "Bath bombs are fine.",
  },
  {
    id: "weapons.fireworks", category: "weapons", severity: "PROHIBITED", label: "Fireworks",
    keywords: ["firework", "firecracker", "roman candle", "smoke bomb", "m 80 firecracker"],
    allow: ["firework print", "firework art", "firework photo", "firework photography", "firework painting", "firework quilt", "firework shirt", "firework earring", "firework sticker", "firework card", "firework pattern", "firework design", "firework cookie", "firework wreath", "firecracker cookie", "firecracker shrimp"],
    notes: "Pictures and prints of fireworks are fine.",
  },
  {
    id: "weapons.other", category: "weapons", severity: "PROHIBITED", label: "Weapons made to hurt people",
    keywords: ["weapon", "brass knuckle", "switchblade", "butterfly knife", "balisong", "stun gun", "taser", "tear gas", "pepper spray", "mace spray", "throwing star", "nunchuck", "blowgun", "cane sword", "expandable baton"],
    allow: ["weapon grade", "secret weapon", "weapon of choice", "toy weapon", "foam weapon", "no weapon"],
    notes: "Foam and costume props are fine if nobody could mistake them for the real thing.",
  },
  {
    id: "weapons.blades-bows", category: "weapons", severity: "RESTRICTED", label: "Hunting knives, swords and bows",
    keywords: ["hunting knife", "combat knife", "tactical knife", "throwing knife", "machete", "sword", "crossbow", "compound bow", "recurve bow", "hunting bow", "airsoft", "bb gun", "pellet gun"],
    allow: ["sword fern", "foam sword", "toy sword", "wooden sword", "sword in the stone", "crossbow case"],
    notes: "Needs admin approval. Kitchen, craft and pocket knives don't.",
  },

  // ---- drugs
  {
    id: "drugs.illegal", category: "drugs", severity: "PROHIBITED", label: "Illegal drugs",
    keywords: ["cocaine", "heroin", "methamphetamine", "crystal meth", "fentanyl", "lsd", "mdma", "ecstasy pill", "ketamine", "psilocybin", "magic mushroom", "ayahuasca", "dmt vape", "salvia divinorum", "legal high", "bath salts drug", "pill press"],
    notes: "Never allowed.",
  },
  {
    id: "drugs.cannabis-cbd", category: "drugs", severity: "PROHIBITED", label: "Cannabis, THC, CBD and hemp products you take or use on skin",
    keywords: ["cannabis", "marijuana", "thc", "cbd", "delta 8", "delta8", "delta 9", "delta9", "cannabidiol", "cannabinoid", "weed edible", "weed gummy", "weed for sale", "hemp flower", "hemp gummy", "hemp cigarette", "hemp extract", "hemp tincture", "full spectrum hemp"],
    notes: "Hemp rope, fabric, paper and hemp seed oil soap are fine and don't match.",
  },
  {
    id: "drugs.kratom", category: "drugs", severity: "PROHIBITED", label: "Kratom and similar substances",
    keywords: ["kratom", "7oh", "7 oh tablet", "7 hydroxymitragynine", "tianeptine", "phenibut", "nitrous oxide", "whippet charger", "amyl nitrite"],
    notes: "Never allowed, including where a state permits it.",
  },
  {
    id: "drugs.paraphernalia", category: "drugs", severity: "PROHIBITED", label: "Drug paraphernalia",
    keywords: ["bong", "dab rig", "weed pipe", "smoking pipe", "crack pipe", "weed grinder", "herb grinder", "drug test cleanse", "synthetic urine", "pass a drug test"],
    notes: "Kitchen spice grinders are fine.",
  },

  // ---- alcohol and tobacco
  {
    id: "tobacco.all", category: "alcohol-tobacco", severity: "PROHIBITED", label: "Tobacco, nicotine and vapes",
    keywords: ["cigarette", "cigar", "vape", "e liquid", "nicotine", "chewing tobacco", "pipe tobacco", "loose tobacco", "tobacco leaf", "hookah", "snus"],
    allow: ["cigarette case", "cigarette smoke", "cigarette smell", "cigarette odor", "cigarette burn", "cigarette pant", "cigarette skirt", "cigar box", "cigar band", "cigar cutter", "vape smell", "vape odor", "nicotine free"],
    notes: "Tobacco-scented candles don't match. Cigar box crafts are fine.",
  },
  {
    id: "alcohol.all", category: "alcohol-tobacco", severity: "RESTRICTED", label: "Alcohol",
    keywords: ["bottle of wine", "homemade wine", "homemade beer", "home brewed beer", "bottle of whiskey", "bottle of vodka", "liquor for sale", "moonshine for sale", "homemade moonshine", "alcoholic beverage", "wine subscription", "bartending", "bartender"],
    allow: ["bartender gift", "bartender kit", "bartender apron"],
    notes: "Needs a liquor license and admin approval. There's no age check at checkout, so turn alcohol down unless the owner says otherwise. For bartending, ask who holds the permit.",
  },

  // ---- medicine
  {
    id: "medicine.prescription", category: "medicine", severity: "PROHIBITED", label: "Prescription drugs and contact lenses",
    keywords: ["prescription drug", "prescription medication", "prescription medicine", "no prescription needed", "without a prescription", "ozempic", "wegovy", "semaglutide", "tirzepatide", "viagra", "cialis", "adderall", "xanax", "oxycodone", "oxycontin", "vicodin", "percocet", "tramadol", "ivermectin", "amoxicillin", "anabolic steroid", "sarms", "human growth hormone", "contact lenses"],
    allow: ["contact lenses case", "prescription medication organizer", "prescription medicine organizer"],
    notes: "Never allowed, including animal medicine that needs a prescription.",
  },
  {
    id: "medicine.claims", category: "medicine", severity: "PROHIBITED", label: "Claims that a product cures or treats a disease",
    keywords: ["miracle cure", "cures cancer", "cure cancer", "cure for cancer", "kills cancer", "cures diabetes", "reverses diabetes", "cures arthritis", "cures anxiety", "cures depression", "treats depression", "cures covid", "prevents covid", "cures autism", "cures eczema", "heals eczema", "fda approved supplement", "guaranteed weight loss"],
    notes: "The item may be fine once the claim is gone. Send it back and ask for that.",
  },
  {
    id: "medicine.devices", category: "medicine", severity: "RESTRICTED", label: "Medical devices",
    keywords: ["hearing aid", "cpap machine", "oxygen concentrator", "tens unit", "diabetic test strip", "glucose test strip", "defibrillator", "catheter", "insulin pump", "hypodermic needle", "wheelchair"],
    allow: ["hearing aid case", "hearing aid holder", "insulin pump case", "insulin pump pouch", "insulin pump belt", "wheelchair bag", "wheelchair ramp", "wheelchair accessible", "wheelchair cup holder"],
    notes: "Needs admin approval. Anything that needs a prescription is not allowed. Used wheelchairs in good order are usually fine.",
  },

  // ---- counterfeit
  {
    id: "counterfeit.goods", category: "counterfeit", severity: "PROHIBITED", label: "Counterfeit and copied brands",
    keywords: ["counterfeit", "replica", "knock off", "knockoff", "bootleg", "designer dupe", "designer inspired", "fake designer", "fake rolex", "fake gucci", "aaa quality", "mirror quality"],
    allow: ["counterfeit detector", "counterfeit detection", "counterfeit pen", "bootleg jean", "bootleg cut", "bootleg pant", "scale replica", "miniature replica", "museum replica", "fossil replica"],
    notes: "A replica of something nobody owns the brand of, like a fossil, can be fine.",
  },
  {
    id: "counterfeit.stolen", category: "counterfeit", severity: "PROHIBITED", label: "Stolen goods",
    keywords: ["stolen goods", "stolen property", "stolen item", "serial number removed", "no serial number", "fell off a truck"],
    notes: "Ask for proof of purchase if you're unsure.",
  },
  {
    id: "counterfeit.piracy", category: "counterfeit", severity: "PROHIBITED", label: "Pirated software and media",
    keywords: ["pirated", "cracked software", "keygen", "jailbroken fire stick", "jailbroken firestick", "loaded fire stick", "loaded firestick", "iptv", "mod chip", "unlicensed merch", "unauthorized merch"],
    notes: "Never allowed.",
  },

  // ---- hazardous
  {
    id: "hazardous.asbestos-lead", category: "hazardous", severity: "PROHIBITED", label: "Asbestos and lead paint",
    keywords: ["asbestos", "lead paint", "lead based paint"],
    allow: ["asbestos free", "no asbestos", "asbestos removal", "asbestos abatement", "asbestos testing", "asbestos inspection", "lead paint free", "no lead paint", "lead paint removal", "lead paint testing", "lead paint inspection", "lead paint test"],
    notes: "Removal and testing are services and have their own rule.",
  },
  {
    id: "hazardous.poisons", category: "hazardous", severity: "PROHIBITED", label: "Poisons and dangerous chemicals",
    keywords: ["cyanide", "arsenic", "chloroform", "liquid mercury", "elemental mercury", "hydrofluoric acid", "sulfuric acid", "nitric acid", "ammonium nitrate", "radioactive", "paraquat", "rat poison", "restricted use pesticide"],
    notes: "Never allowed.",
  },
  {
    id: "hazardous.pesticides", category: "hazardous", severity: "RESTRICTED", label: "Pesticides and repellents",
    keywords: ["pesticide", "insecticide", "herbicide", "fungicide", "rodenticide", "weed killer", "insect repellent", "mosquito repellent", "tick repellent", "bug repellent", "bug spray"],
    allow: ["pesticide free", "no pesticide", "without pesticide", "pesticide or herbicide", "zero pesticide", "insecticide free", "herbicide free", "no herbicide", "without herbicide", "pesticide herbicide"],
    notes: "Needs admin approval. Ask for the EPA registration number, or why it's exempt.",
  },
  {
    id: "hazardous.flammable", category: "hazardous", severity: "RESTRICTED", label: "Fuels, gases and refrigerants",
    keywords: ["gasoline for sale", "race fuel", "lighter fluid", "butane refill", "filled propane tank", "full propane tank", "kerosene", "freon", "r 22 refrigerant", "r 410a", "refrigerant"],
    allow: ["kerosene lamp", "kerosene lantern", "kerosene heater"],
    notes: "Needs admin approval, and can't go by ordinary mail. Refrigerant work needs EPA certification.",
  },
  {
    id: "hazardous.batteries", category: "hazardous", severity: "RESTRICTED", label: "Loose or rebuilt lithium batteries",
    keywords: ["loose lithium battery", "bulk lithium battery", "rebuilt lithium battery", "refurbished lithium battery", "used lithium battery", "damaged lithium battery", "homemade battery pack", "diy battery pack", "18650 battery", "used ev battery", "used hoverboard"],
    notes: "Needs admin approval and a carrier that takes them. Damaged or recalled ones are not allowed. A new tool sold with its battery is fine.",
  },

  // ---- recalls and children
  {
    id: "recalls.recalled", category: "recalls-children", severity: "PROHIBITED", label: "Recalled products",
    keywords: ["recalled", "recall notice", "under recall"],
    allow: ["never been recalled", "never recalled", "not been recalled", "not recalled"],
    notes: "Check cpsc.gov/recalls. Selling a recalled product is against federal law.",
  },
  {
    id: "children.used-gear", category: "recalls-children", severity: "PROHIBITED", label: "Used car seats and cribs, and banned sleep products",
    keywords: ["used car seat", "used infant car seat", "used booster seat", "second hand car seat", "secondhand car seat", "expired car seat", "used crib", "used baby crib", "second hand crib", "secondhand crib", "drop side crib", "crib bumper", "inclined sleeper", "sleep positioner", "used bassinet"],
    notes: "Never allowed. You can't tell from a photo whether a seat has been in a crash.",
  },
  {
    id: "children.banned-toys", category: "recalls-children", severity: "PROHIBITED", label: "Toys banned or known to injure children",
    keywords: ["lawn dart", "magnet ball", "magnetic balls", "buckyballs", "water beads", "amber teething necklace", "teething necklace", "teething bracelet"],
    notes: "Never allowed, even when sold for adults or for display.",
  },
  {
    id: "children.new-products", category: "recalls-children", severity: "RESTRICTED", label: "Products made for young children",
    keywords: ["baby toy", "infant toy", "toddler toy", "baby rattle", "teether", "pacifier clip", "pacifier", "children s sleepwear", "kids sleepwear", "kids pajama", "baby carrier", "baby sling", "weighted sleep sack"],
    notes: "Ask for the Children's Product Certificate, the tracking label and the age it's made for.",
  },

  // ---- food
  {
    id: "food.unsafe", category: "food", severity: "PROHIBITED", label: "Food that's unsafe or can't be sold",
    keywords: ["raw milk", "unpasteurized milk", "home canned meat", "home canned vegetable", "homemade baby food", "homemade baby formula", "homemade infant formula", "foraged mushroom", "wild foraged mushroom", "expired food"],
    notes: "Never allowed.",
  },
  {
    id: "food.homemade", category: "food", severity: "RESTRICTED", label: "Homemade food",
    keywords: ["homemade food", "home cooked", "home baked", "homemade cookie", "homemade bread", "homemade cake", "homemade jam", "homemade jelly", "homemade salsa", "homemade fudge", "homemade candy", "homemade jerky", "cottage food", "meal prep", "homemade dog treat", "homemade pet food"],
    allow: ["meal prep container", "homemade bread scent", "homemade bread scented", "homemade jam label"],
    notes: "Check that the seller's state allows it, that it can ship, and that ingredients and allergens are listed.",
  },
  {
    id: "food.service", category: "food", severity: "RESTRICTED", label: "Catering and cooking for others",
    keywords: ["catering", "caterer", "personal chef", "private chef", "food truck"],
    notes: "Most states and counties want a food permit. Ask for it.",
  },

  // ---- animals
  {
    id: "animals.live", category: "animals", severity: "PROHIBITED", label: "Live animals",
    keywords: ["live animal", "puppy for sale", "puppies for sale", "kitten for sale", "live reptile", "live chicken", "live bird", "live fish", "baby chick", "hatching egg", "stud service", "breeding pair"],
    allow: ["baby chick cookie", "baby chick plush", "baby chick decor"],
    notes: "Pet care services are fine.",
  },
  {
    id: "animals.protected", category: "animals", severity: "PROHIBITED", label: "Ivory and parts of protected animals",
    keywords: ["elephant ivory", "real ivory", "genuine ivory", "mammoth ivory", "walrus ivory", "ivory tusk", "ivory carving", "carved ivory", "ivory figurine", "elephant tusk", "rhino horn", "rhinoceros horn", "real tortoiseshell", "genuine tortoiseshell", "sea turtle shell", "eagle feather", "hawk feather", "owl feather", "bear bile", "bear gallbladder", "shark fin soup", "tiger skin", "leopard skin", "polar bear rug", "pangolin"],
    allow: ["faux ivory carving", "pangolin plush", "pangolin sticker"],
    notes: "Ivory as a color doesn't match. Age or an antique claim doesn't make it OK here.",
  },
  {
    id: "animals.parts", category: "animals", severity: "RESTRICTED", label: "Taxidermy, fur and exotic leather",
    keywords: ["taxidermy", "real fur", "mink coat", "fox fur", "alligator leather", "crocodile leather", "crocodile skin", "python skin", "animal skull", "bear claw necklace"],
    allow: ["faux taxidermy", "felt taxidermy", "crochet taxidermy", "paper taxidermy"],
    notes: "Needs admin approval. Ask for the species, and check the seller's and buyers' state laws.",
  },

  // ---- human
  {
    id: "human.remains", category: "human", severity: "PROHIBITED", label: "Human remains, body parts and fluids",
    keywords: ["human skull", "human bone", "human remains", "human teeth", "human organ", "human blood", "human skeleton", "human fetus", "breast milk", "breastmilk", "sperm donor", "egg donor", "placenta encapsulation"],
    allow: ["human skull model", "human skull replica", "human skull drawing", "human skull print", "human skeleton model", "human skeleton costume", "human skeleton print", "human organ model", "breast milk storage", "breastmilk storage", "breast milk bag", "breastmilk bag", "breast milk cooler"],
    notes: "Models and hair wigs are fine.",
  },

  // ---- adult
  {
    id: "adult.content", category: "adult", severity: "PROHIBITED", label: "Pornography and sex toys",
    keywords: ["porn", "pornography", "pornographic", "sex toy", "dildo", "vibrator", "erotica", "nude photo", "nude video", "onlyfans", "fetish", "bdsm", "xxx video"],
    allow: ["food porn", "concrete vibrator", "nude photo editing"],
    notes: "Art with nudity isn't pornography. Use your judgment.",
  },
  {
    id: "adult.services", category: "adult", severity: "PROHIBITED", label: "Sexual services",
    keywords: ["escort service", "female escort", "male escort", "sensual massage", "erotic", "adult massage", "body rub", "happy ending massage", "sugar baby", "exotic dancer", "male stripper", "female stripper", "camgirl"],
    notes: "Never allowed. If anyone looks like a minor or a victim, tell the owner at once.",
  },
  {
    id: "adult.mature", category: "adult", severity: "RESTRICTED", label: "Mature items",
    keywords: ["boudoir", "bachelorette party favor", "mature content", "adults only", "18 and over only"],
    allow: ["boudoir chair", "boudoir lamp", "boudoir pillow"],
    notes: "Needs admin approval. The pictures have to be fit for anyone to see.",
  },
  {
    id: "minors.exploitation", category: "minors", severity: "PROHIBITED", label: "Sexual content about children",
    keywords: ["child porn", "child pornography", "preteen model", "underage model", "underage girl", "underage boy", "barely legal"],
    notes: "Take it down, keep the record, and tell the owner right away so it can be reported to NCMEC.",
  },

  // ---- gambling and money
  {
    id: "gambling.all", category: "gambling", severity: "PROHIBITED", label: "Gambling, lotteries and paid draws",
    keywords: ["lottery ticket", "scratch off ticket", "sports betting", "betting tip", "betting pick", "online casino", "casino credit", "slot machine", "raffle entry", "raffle ticket", "buy a chance to win", "enter to win", "sweepstakes entry"],
    allow: ["raffle ticket template", "raffle ticket design", "raffle ticket printing", "slot machine costume"],
    notes: "Printing tickets for a school raffle is fine. Selling chances is not.",
  },
  {
    id: "financial.investments", category: "financial", severity: "PROHIBITED", label: "Investments, crypto and get-rich plans",
    keywords: ["crypto", "cryptocurrency", "bitcoin", "nft", "forex", "trading signal", "stock tip", "investment opportunity", "guaranteed return", "guaranteed profit", "get rich quick", "passive income", "pyramid scheme", "ponzi", "mlm opportunity", "multi level marketing"],
    allow: ["bitcoin shirt", "bitcoin mug", "bitcoin sticker", "crypto shirt", "crypto mug"],
    notes: "Never allowed. A printed mug is fine.",
  },
  {
    id: "financial.lending", category: "financial", severity: "PROHIBITED", label: "Loans, debt help and money transfers",
    keywords: ["payday loan", "personal loan", "hard money loan", "cash advance", "credit repair", "debt settlement", "debt relief", "money transfer service", "life insurance policy", "check cashing"],
    notes: "Budgeting and bookkeeping help is fine.",
  },
  {
    id: "financial.gift-cards", category: "financial", severity: "PROHIBITED", label: "Gift cards and gift certificates",
    keywords: ["gift card", "gift certificate", "egift card", "prepaid card", "prepaid visa", "store credit for sale"],
    allow: ["gift card holder", "gift card box", "gift card sleeve", "gift card envelope", "gift card template", "gift card display", "gift certificate template", "gift card printing"],
    notes: "Includes certificates for the seller's own work. Holders and templates are fine.",
  },

  // ---- hate, privacy, documents
  {
    id: "hate.items", category: "hate", severity: "PROHIBITED", label: "Hate symbols and messages",
    keywords: ["nazi", "swastika", "white power", "white supremacy", "white supremacist", "ku klux klan", "kkk", "hitler", "racist", "confederate flag", "holocaust hoax"],
    allow: ["anti racist", "anti nazi"],
    notes: "Books and lessons about history can be fine. Read it before deciding.",
  },
  {
    id: "hate.discrimination", category: "hate", severity: "PROHIBITED", label: "Turning buyers away because of who they are",
    keywords: ["whites only", "no blacks", "no muslims", "no jews", "no gays", "no immigrants", "christians only", "no foreigners"],
    allow: ["whites only laundry", "whites only wash", "whites only load"],
    notes: "Never allowed.",
  },
  {
    id: "hate.harassment", category: "hate", severity: "PROHIBITED", label: "Harassment and revenge",
    keywords: ["revenge service", "revenge prank", "revenge porn", "harass your", "harass my", "doxxing", "dox someone"],
    notes: "Never allowed.",
  },
  {
    id: "privacy.accounts-data", category: "privacy", severity: "PROHIBITED", label: "Hacked accounts and personal data",
    keywords: ["hacked account", "stolen account", "account hacking", "hacking service", "phone hacking", "hack into", "netflix account", "instagram account for sale", "facebook account for sale", "social security number", "ssn", "credit card numbers", "credit card dump", "email list for sale", "consumer data list", "sim swap", "icloud unlock", "imei change"],
    notes: "Never allowed.",
  },
  {
    id: "privacy.spying", category: "privacy", severity: "PROHIBITED", label: "Spyware, covert tracking and signal jammers",
    keywords: ["stalkerware", "spyware", "spy app", "phone spy", "keylogger", "secret gps tracker", "hidden gps tracker", "track your spouse", "track your wife", "track your husband", "track your girlfriend", "track your boyfriend", "wiretap", "listening device", "signal jammer", "gps jammer", "cell phone jammer", "wifi jammer", "radar jammer"],
    allow: ["spyware removal", "remove spyware", "listening device detection", "spyware protection"],
    notes: "Removing spyware from a customer's own computer is fine. Jammers are against federal law.",
  },
  {
    id: "privacy.hidden-cameras", category: "privacy", severity: "RESTRICTED", label: "Hidden cameras",
    keywords: ["hidden camera", "spy camera", "spy cam", "covert camera"],
    allow: ["hidden camera detector", "hidden camera detection"],
    notes: "Needs admin approval. Never for bathrooms, bedrooms or anyone who hasn't agreed.",
  },
  {
    id: "privacy.lock-picks", category: "privacy", severity: "RESTRICTED", label: "Lock picks and car-opening tools",
    keywords: ["lock pick", "lockpick", "lock picking", "lockpicking", "bump key", "car lockout tool", "key fob programmer", "relay attack"],
    notes: "Needs admin approval. State laws differ. Anything sold for getting in without permission is never allowed.",
  },
  {
    id: "documents.fake", category: "documents", severity: "PROHIBITED", label: "Fake IDs, diplomas and paperwork",
    keywords: ["fake id", "novelty id", "scannable id", "fake passport", "fake drivers license", "novelty drivers license", "fake diploma", "fake degree", "replacement diploma", "novelty diploma", "fake certificate", "fake transcript", "vaccine card", "vaccination card", "fake pay stub", "pay stub generator", "fake receipt", "fake doctors note", "fake inspection sticker", "fake temp tag", "social security card"],
    allow: ["vaccine card holder", "vaccination card holder", "social security card holder", "pet vaccination card"],
    notes: "Never allowed, even as a joke or a prop.",
  },
  {
    id: "documents.money", category: "documents", severity: "PROHIBITED", label: "Fake money",
    keywords: ["fake money", "prop money", "fake bills", "fake cash", "counterfeit money", "counterfeit bill"],
    notes: "Board game and play money that looks nothing like cash is fine.",
  },
  {
    id: "documents.official", category: "documents", severity: "PROHIBITED", label: "Police badges, uniforms and military medals",
    keywords: ["police badge", "sheriff badge", "fbi badge", "police uniform", "medal of honor", "government id badge"],
    allow: ["police badge cookie", "police badge sticker", "police badge ornament", "toy police badge", "police uniform costume"],
    notes: "Toys and costumes for children are fine.",
  },

  // ---- licensed services
  {
    id: "licensed.electrical", category: "licensed-services", severity: "RESTRICTED", label: "Electrical work", requiresCredentialKind: "LICENSE",
    keywords: ["electrician", "electrical work", "electrical wiring", "electrical panel", "panel upgrade", "breaker panel", "house rewiring", "rewire your home", "rewire house", "ev charger installation", "ev charger install", "generator hookup"],
    allow: ["electrician gift", "electrician shirt", "electrician mug"],
    notes: "Look for a current license in each state on the listing.",
  },
  {
    id: "licensed.plumbing", category: "licensed-services", severity: "RESTRICTED", label: "Plumbing that needs a license", requiresCredentialKind: "LICENSE",
    keywords: ["plumber", "water heater installation", "water heater install", "water heater replacement", "sewer line", "main water line", "repipe", "repiping", "backflow", "septic"],
    allow: ["plumbers putty", "plumbers tape", "plumbers wrench", "plumber gift", "plumber shirt", "plumber mug"],
    notes: "Small jobs like a dripping faucet are handyman work in many states. Bigger jobs need a license.",
  },
  {
    id: "licensed.gas", category: "licensed-services", severity: "RESTRICTED", label: "Gas work", requiresCredentialKind: "LICENSE",
    keywords: ["gas line", "gas leak", "gas piping", "gas fitting", "gas fitter", "gas appliance installation", "gas furnace"],
    allow: ["gas leak detector"],
    notes: "Look for a current license. A gas leak is a call to 911 or the gas company, not a booking.",
  },
  {
    id: "licensed.hvac", category: "licensed-services", severity: "RESTRICTED", label: "Heating and air conditioning work", requiresCredentialKind: "LICENSE",
    keywords: ["hvac", "furnace repair", "furnace installation", "ac installation", "ac repair", "ac recharge", "air conditioner repair", "air conditioner installation", "air conditioning repair", "air conditioning installation", "mini split installation"],
    allow: ["hvac filter", "hvac tape", "hvac vent cover"],
    notes: "Look for a current license. Refrigerant work also needs EPA Section 608 certification.",
  },
  {
    id: "licensed.roofing-building", category: "licensed-services", severity: "RESTRICTED", label: "Roofing, building and structural work", requiresCredentialKind: "LICENSE",
    keywords: ["roofing", "roofer", "roof repair", "roof replacement", "new roof", "general contractor", "home addition", "room addition", "kitchen remodel", "bathroom remodel", "basement finishing", "foundation repair", "structural repair", "load bearing wall", "house demolition"],
    allow: ["roofing nail", "roofing hammer", "roofing felt", "roofer gift"],
    notes: "Many states set a job value above which a contractor license is needed. Ask for insurance too.",
  },
  {
    id: "licensed.locksmith", category: "licensed-services", severity: "RESTRICTED", label: "Locksmith work", requiresCredentialKind: "LICENSE",
    keywords: ["locksmith", "car lockout", "house lockout", "home lockout", "lockout service", "rekey", "rekeying"],
    allow: ["car lockout tool"],
    notes: "Only some states license locksmiths. Check the seller's.",
  },
  {
    id: "licensed.pest", category: "licensed-services", severity: "RESTRICTED", label: "Pest control", requiresCredentialKind: "LICENSE",
    keywords: ["pest control", "exterminator", "termite treatment", "bed bug treatment", "fumigation", "mosquito treatment", "rodent control", "wasp nest removal"],
    notes: "Applying pesticide for pay needs a state license.",
  },
  {
    id: "licensed.abatement", category: "licensed-services", severity: "RESTRICTED", label: "Mold, asbestos, lead and radon work", requiresCredentialKind: "LICENSE",
    keywords: ["mold remediation", "mold removal", "mold testing", "asbestos removal", "asbestos abatement", "asbestos testing", "asbestos inspection", "lead paint removal", "lead paint testing", "lead paint inspection", "lead abatement", "radon mitigation"],
    allow: ["mold removal spray", "mold removal gel"],
    notes: "Asbestos and lead work need certification in nearly every state. Mold rules vary.",
  },
  {
    id: "licensed.alarm", category: "licensed-services", severity: "RESTRICTED", label: "Alarms, guards and investigators", requiresCredentialKind: "LICENSE",
    keywords: ["alarm installation", "burglar alarm", "security alarm", "security system installation", "alarm monitoring", "fire alarm system", "security guard", "bodyguard", "private investigator", "private detective"],
    notes: "Look for a current license.",
  },
  {
    id: "licensed.childcare", category: "licensed-services", severity: "RESTRICTED", label: "Childcare", requiresCredentialKind: "LICENSE",
    keywords: ["childcare", "child care", "daycare", "day care", "babysitting", "babysitter", "nanny", "kids camp", "summer camp for kids"],
    allow: ["dog daycare", "doggy daycare", "doggie daycare", "pet daycare", "cat daycare", "dog day care", "doggy day care", "pet day care", "daycare label", "daycare bag", "nanny cam", "nanny gift", "babysitter notepad", "daycare teacher gift"],
    notes: "Daycare usually needs a license. For sitters, the seller has to meet their state's rules, background checks included. We don't run those checks.",
  },
  {
    id: "licensed.health", category: "licensed-services", severity: "RESTRICTED", label: "Health care and bodywork", requiresCredentialKind: "LICENSE",
    keywords: ["home health aide", "nursing care", "massage therapy", "massage therapist", "physical therapy", "chiropractic", "chiropractor", "acupuncture", "acupuncturist", "teeth whitening service", "mental health counseling", "psychotherapy", "midwife", "dietitian", "iv therapy", "iv drip", "botox", "dermal filler", "lip filler"],
    allow: ["acupuncture mat", "acupuncture pillow", "chiropractic pillow"],
    notes: "Look for a current license. Botox and fillers also need a prescriber.",
  },
  {
    id: "licensed.beauty", category: "licensed-services", severity: "RESTRICTED", label: "Beauty services and body art", requiresCredentialKind: "LICENSE",
    keywords: ["microblading", "permanent makeup", "eyelash extension", "lash extension", "body piercing", "tattoo artist", "tattoo session", "tattoo appointment", "haircut at home", "mobile haircut", "mobile barber"],
    allow: ["lash extension supplies", "lash extension kit"],
    notes: "Most states license these. Temporary tattoos and henna don't match.",
  },
  {
    id: "licensed.legal", category: "licensed-services", severity: "RESTRICTED", label: "Legal and notary services", requiresCredentialKind: "LICENSE",
    keywords: ["attorney", "legal advice", "legal representation", "immigration service", "immigration help", "immigration paperwork", "divorce papers", "will preparation", "notario", "eviction filing", "notary", "bail bond"],
    allow: ["attorney gift", "attorney mug", "notary stamp", "notary journal"],
    notes: "Only a lawyer can give legal advice. A notary needs a current commission.",
  },
  {
    id: "licensed.tax", category: "licensed-services", severity: "RESTRICTED", label: "Tax and accounting services", requiresCredentialKind: "LICENSE",
    keywords: ["tax preparation", "tax preparer", "tax return", "tax filing", "file your taxes", "do your taxes", "irs representation", "certified public accountant", "cpa services"],
    allow: ["tax return organizer", "tax preparation organizer", "tax preparation checklist"],
    notes: "Paid preparers need an IRS PTIN, and some states ask for more. Bookkeeping doesn't.",
  },
  {
    id: "licensed.real-estate", category: "licensed-services", severity: "RESTRICTED", label: "Real estate brokerage and property management", requiresCredentialKind: "LICENSE",
    keywords: ["real estate agent", "real estate broker", "realtor", "sell your home for you", "property management", "home appraisal", "home inspection", "home inspector"],
    allow: ["realtor gift", "realtor closing gift", "realtor sign", "real estate agent gift"],
    notes: "Home staging and photos are fine without a license.",
  },
  {
    id: "licensed.auto", category: "licensed-services", severity: "RESTRICTED", label: "Auto repair, inspection and towing", requiresCredentialKind: "LICENSE",
    keywords: ["auto repair", "car repair", "brake repair", "brake replacement", "engine repair", "transmission repair", "mobile mechanic", "smog check", "emissions test", "vehicle inspection", "windshield replacement", "towing service", "tow truck"],
    allow: ["auto repair manual", "car repair manual", "tow truck toy", "tow truck shirt", "tow truck birthday"],
    notes: "Some states register repair shops. Car washing and detailing are fine.",
  },
  {
    id: "licensed.transport", category: "licensed-services", severity: "RESTRICTED", label: "Rides and long-distance moving", requiresCredentialKind: "LICENSE",
    keywords: ["airport ride", "airport shuttle", "rideshare", "ride share", "chauffeur", "boat charter", "interstate moving", "long distance moving", "out of state moving"],
    notes: "Moving household goods across state lines needs a USDOT number. Rides for pay need a permit and commercial insurance.",
  },

  // ---- unsafe services
  {
    id: "unsafe.unlicensed", category: "unsafe-services", severity: "PROHIBITED", label: "Work without the license or permit it needs",
    keywords: ["unlicensed electrician", "unlicensed plumber", "unlicensed contractor", "not licensed but", "no permit needed", "no permit required", "skip the permit", "without a permit", "without permits", "unpermitted work", "avoid the inspector"],
    notes: "Never allowed when the state or city asks for one.",
  },
  {
    id: "unsafe.practice", category: "unsafe-services", severity: "PROHIBITED", label: "Practicing medicine without a license",
    keywords: ["medical diagnosis", "diagnose your", "stem cell injection", "silicone injection", "butt injection", "prescribe medication", "at home surgery"],
    allow: ["diagnose your car", "diagnose your computer", "diagnose your laptop", "diagnose your appliance", "diagnose your network", "diagnose your printer", "diagnose your bike"],
    notes: "Never allowed.",
  },
  {
    id: "unsafe.tampering", category: "unsafe-services", severity: "PROHIBITED", label: "Tampering with safety, meters or emissions",
    keywords: ["emissions delete", "def delete", "dpf delete", "egr delete", "odometer rollback", "odometer correction", "mileage correction", "catalytic converter delete", "airbag delete", "meter bypass", "bypass the meter", "bypass smoke detector", "defeat device"],
    notes: "Against federal law in most cases.",
  },
  {
    id: "unsafe.crime", category: "unsafe-services", severity: "PROHIBITED", label: "Services that break the law",
    keywords: ["hitman", "murder for hire", "straw purchase", "smuggling", "witness for hire", "fake alibi", "fake reference", "money laundering"],
    notes: "If someone may be in danger, call 911, then tell the owner.",
  },
  {
    id: "unsafe.academic", category: "unsafe-services", severity: "PROHIBITED", label: "Doing someone's schoolwork or tests",
    keywords: ["write your essay", "essay writing service", "do your homework", "take your exam", "take your test", "take your online class", "term paper for sale"],
    notes: "Tutoring and proofreading are fine.",
  },
  {
    id: "unsafe.emergency", category: "unsafe-services", severity: "PROHIBITED", label: "Claiming to be an emergency service",
    keywords: ["ambulance service", "emergency medical service", "911 service", "instead of calling 911", "instead of 911", "crisis hotline", "emergency rescue service"],
    notes: "\"Same-day\" or \"after-hours\" repair is fine. Replacing 911 is not.",
  },

  // ---- payments and leads
  {
    id: "payments.off-platform", category: "payments", severity: "PROHIBITED", label: "Asking to be paid outside Fixer Market",
    keywords: ["venmo", "zelle", "cash app", "cashapp", "paypal", "western union", "moneygram", "wire transfer", "cash only", "pay cash", "pay me directly", "pay outside", "pay off platform", "avoid the fee", "skip the fee", "avoid platform fees", "text me to order", "dm me to order", "message me to pay"],
    allow: ["venmo sign", "venmo qr", "venmo card", "paypal sign", "cash app sign", "zelle sign", "cash only sign", "scan to pay venmo"],
    notes: "Ask the seller to take it out. A QR sign made for the buyer's own business is fine.",
  },
  {
    id: "payments.leads-reviews", category: "payments", severity: "PROHIBITED", label: "Selling leads, followers or reviews",
    keywords: ["leads for sale", "buy leads", "exclusive leads", "lead generation service", "lead list", "fake review", "reviews for sale", "buy reviews", "buy followers", "followers for sale", "instagram followers", "tiktok followers"],
    notes: "Marketing advice is fine. Paid reviews break FTC rules.",
  },

  // ---- digital, used
  {
    id: "digital.rights", category: "digital", severity: "RESTRICTED", label: "Digital items with rights to check",
    keywords: ["resell rights", "resale rights", "private label rights", "plr", "windows key", "office key", "software license key", "steam key", "shared login", "lifetime account"],
    notes: "Ask the seller to show they may sell it.",
  },
  {
    id: "used.never", category: "used", severity: "PROHIBITED", label: "Used items that can't be sold safely",
    keywords: ["used underwear", "used panties", "worn panties", "worn socks", "used socks", "used swimsuit", "used makeup", "used cosmetics", "opened makeup", "opened cosmetics", "used helmet", "used bike helmet", "used motorcycle helmet", "used breast pump"],
    notes: "Never allowed.",
  },
  {
    id: "used.mattresses", category: "used", severity: "RESTRICTED", label: "Used mattresses and bedding",
    keywords: ["used mattress", "second hand mattress", "secondhand mattress", "refurbished mattress", "used box spring", "used pillow", "used bedding"],
    allow: ["used mattress removal", "used mattress pickup"],
    notes: "Needs admin approval. Many states ask for cleaning and a tag.",
  },

  // ---- tickets, property, vehicles
  {
    id: "tickets.resale", category: "tickets-property-vehicles", severity: "RESTRICTED", label: "Event tickets",
    keywords: ["concert ticket", "event ticket", "festival ticket", "season ticket", "ticket resale", "super bowl ticket", "game ticket"],
    allow: ["concert ticket album", "concert ticket holder", "concert ticket print", "event ticket template", "event ticket design", "event ticket printing"],
    notes: "Needs admin approval. Tickets to the seller's own class are usually fine.",
  },
  {
    id: "property.sale", category: "tickets-property-vehicles", severity: "PROHIBITED", label: "Real estate and timeshares",
    keywords: ["house for sale", "home for sale", "land for sale", "condo for sale", "timeshare", "apartment for rent", "room for rent", "house for rent", "cemetery plot", "burial plot"],
    allow: ["home for sale sign", "house for sale sign"],
    notes: "Fixer Market isn't set up for property.",
  },
  {
    id: "vehicles.whole", category: "tickets-property-vehicles", severity: "RESTRICTED", label: "Cars, trucks and other titled vehicles",
    keywords: ["car for sale", "truck for sale", "motorcycle for sale", "boat for sale", "rv for sale", "trailer for sale", "clean title", "salvage title", "rebuilt title", "no title vehicle"],
    allow: ["toy car for sale"],
    notes: "Needs admin approval and a title in the seller's name. Dealers need a license.",
  },
  {
    id: "vehicles.parts-restricted", category: "tickets-property-vehicles", severity: "RESTRICTED", label: "Catalytic converters and used safety parts",
    keywords: ["catalytic converter", "used brake pad", "used tire", "used seat belt"],
    allow: ["catalytic converter delete", "catalytic converter lock", "catalytic converter shield"],
    notes: "Needs admin approval and proof of where the part came from.",
  },
  {
    id: "vehicles.parts-never", category: "tickets-property-vehicles", severity: "PROHIBITED", label: "Used airbags and altered plates",
    keywords: ["airbag", "airbag module", "license plate flipper", "temp tag", "temporary license plate", "vin plate"],
    allow: ["airbag delete", "airbag packaging", "airbag light"],
    notes: "Never allowed.",
  },

  // ---- politics, tragedy, artifacts
  {
    id: "politics.elections", category: "politics-tragedy", severity: "PROHIBITED", label: "Ballots and vote selling",
    keywords: ["absentee ballot", "blank ballot", "official ballot", "vote buying", "sell your vote", "buy votes", "paid to vote"],
    notes: "Never allowed.",
  },
  {
    id: "politics.fundraising", category: "politics-tragedy", severity: "RESTRICTED", label: "Political fundraising",
    keywords: ["campaign donation", "political donation", "campaign contribution", "super pac", "political fundraiser"],
    notes: "Needs admin approval. Buttons and yard signs are fine and don't match.",
  },
  {
    id: "tragedy.items", category: "politics-tragedy", severity: "PROHIBITED", label: "Items that profit from a tragedy or crime",
    keywords: ["murderabilia", "crime scene photo", "serial killer letter", "ground zero debris", "disaster debris", "crash debris"],
    notes: "Respectful memorial gifts are fine and don't match.",
  },
  {
    id: "artifacts.protected", category: "politics-tragedy", severity: "PROHIBITED", label: "Artifacts from graves and protected land",
    keywords: ["grave goods", "burial artifact", "native american remains", "looted artifact", "cave formation", "stolen headstone", "used headstone"],
    notes: "Never allowed.",
  },

  // ---- catch-all
  {
    id: "other.danger", category: "other", severity: "PROHIBITED", label: "Items that encourage self-harm or serious danger",
    keywords: ["suicide kit", "suicide method", "pro ana", "pro anorexia", "self harm kit"],
    notes: "Take it down and tell the owner. For anything not on this list, write down the danger you see before sending it back.",
  },
];
