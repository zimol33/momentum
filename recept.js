/* Momentum – inbyggda recept (genererade). Näringsvärden och kostnad (kr) per portion är ungefärliga.
   Inga recept innehåller valnötter. */
const BUILTIN_RECIPES = [
 {
  "id": "b-proteingrot",
  "builtin": true,
  "name": "Proteingröt med blåbär och jordnötssmör",
  "category": "frukost",
  "servings": 1,
  "time": 10,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 1,
    "unit": "dl",
    "name": "havregryn",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "dl",
    "name": "mjölk",
    "section": "mejeri"
   },
   {
    "amount": 150,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "dl",
    "name": "frysta blåbär",
    "section": "frys"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "jordnötssmör",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "nypa",
    "name": "salt",
    "section": "bas"
   }
  ],
  "steps": [
   "Koka havregryn, mjölk och en nypa salt i en kastrull. Rör om tills gröten tjocknar, ca 3–4 min.",
   "Dra av från plattan och rör ner kvargen.",
   "Toppa med blåbär och jordnötssmör."
  ],
  "nutrition": {
   "kcal": 440,
   "protein": 32,
   "carbs": 44,
   "fat": 14
  },
  "cost": 16
 },
 {
  "id": "b-overnight-oats",
  "builtin": true,
  "name": "Overnight oats med kvarg och hallon",
  "category": "frukost",
  "servings": 1,
  "time": 5,
  "tags": [
   "mealprep",
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 1,
    "unit": "dl",
    "name": "havregryn",
    "section": "skafferi"
   },
   {
    "amount": 200,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "dl",
    "name": "mjölk",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "chiafrön",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "dl",
    "name": "frysta hallon",
    "section": "frys"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "honung",
    "section": "skafferi"
   }
  ],
  "steps": [
   "Blanda havregryn, kvarg, mjölk, chiafrön och honung i en burk med lock.",
   "Lägg hallonen överst.",
   "Ställ i kylen över natten. Håller i 3 dagar – gör gärna flera burkar på en gång."
  ],
  "nutrition": {
   "kcal": 410,
   "protein": 33,
   "carbs": 43,
   "fat": 8
  },
  "cost": 16
 },
 {
  "id": "b-aggrora-keso",
  "builtin": true,
  "name": "Äggröra med keso på fullkornsbröd",
  "category": "frukost",
  "servings": 1,
  "time": 10,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 3,
    "unit": "st",
    "name": "ägg",
    "section": "mejeri"
   },
   {
    "amount": 100,
    "unit": "g",
    "name": "keso",
    "section": "mejeri"
   },
   {
    "amount": 2,
    "unit": "skiva",
    "name": "fullkornsbröd",
    "section": "brod"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "tomat",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Vispa ihop ägg och keso med salt och peppar.",
   "Värm oljan i en stekpanna på medelvärme. Rör långsamt tills äggen har stelnat men fortfarande är krämiga.",
   "Rosta brödet och servera äggröran på brödet med skivad tomat."
  ],
  "nutrition": {
   "kcal": 550,
   "protein": 40,
   "carbs": 35,
   "fat": 27
  },
  "cost": 21
 },
 {
  "id": "b-proteinpannkakor",
  "builtin": true,
  "name": "Proteinpannkakor med keso",
  "category": "frukost",
  "servings": 1,
  "time": 15,
  "tags": [],
  "ingredients": [
   {
    "amount": 1,
    "unit": "dl",
    "name": "havregryn",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "st",
    "name": "ägg",
    "section": "mejeri"
   },
   {
    "amount": 150,
    "unit": "g",
    "name": "keso",
    "section": "mejeri"
   },
   {
    "amount": 0.5,
    "unit": "st",
    "name": "banan",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 1,
    "unit": "dl",
    "name": "frysta blåbär",
    "section": "frys"
   }
  ],
  "steps": [
   "Mixa havregryn, ägg, keso och banan till en slät smet. Låt den svälla 5 min.",
   "Stek små pannkakor i lite olja på medelvärme, ca 2 min per sida.",
   "Servera med blåbären."
  ],
  "nutrition": {
   "kcal": 550,
   "protein": 37,
   "carbs": 43,
   "fat": 24
  },
  "cost": 20
 },
 {
  "id": "b-skyrbowl",
  "builtin": true,
  "name": "Skyrbowl med banan och mandlar",
  "category": "frukost",
  "servings": 1,
  "time": 5,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 300,
    "unit": "g",
    "name": "skyr naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "banan",
    "section": "frukt"
   },
   {
    "amount": 0.5,
    "unit": "dl",
    "name": "havregryn",
    "section": "skafferi"
   },
   {
    "amount": 15,
    "unit": "g",
    "name": "mandlar",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "honung",
    "section": "skafferi"
   }
  ],
  "steps": [
   "Lägg skyren i en skål.",
   "Toppa med skivad banan, havregryn, grovhackade mandlar och honung."
  ],
  "nutrition": {
   "kcal": 480,
   "protein": 40,
   "carbs": 54,
   "fat": 10
  },
  "cost": 20
 },
 {
  "id": "b-kyckling-ris-broccoli",
  "builtin": true,
  "name": "Kyckling med ris och broccoli",
  "category": "middag",
  "servings": 4,
  "time": 30,
  "tags": [
   "mealprep"
  ],
  "ingredients": [
   {
    "amount": 600,
    "unit": "g",
    "name": "kycklingfilé",
    "section": "kott"
   },
   {
    "amount": 4,
    "unit": "dl",
    "name": "jasminris",
    "section": "skafferi"
   },
   {
    "amount": 500,
    "unit": "g",
    "name": "broccoli",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "msk",
    "name": "japansk soja",
    "section": "kryddor"
   },
   {
    "amount": 2,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 2,
    "unit": "klyfta",
    "name": "vitlök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "citron",
    "section": "frukt"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Koka riset enligt förpackningen.",
   "Skär kycklingen i bitar och stek i olivoljan tills den är genomstekt. Krydda med salt, peppar och pressad vitlök.",
   "Dela broccolin i buketter och koka eller ånga dem 3–4 min.",
   "Blanda kycklingen med sojan och lite citronsaft.",
   "Fördela ris, kyckling och broccoli i 4 matlådor. Håller 3–4 dagar i kylen."
  ],
  "nutrition": {
   "kcal": 570,
   "protein": 46,
   "carbs": 73,
   "fat": 10
  },
  "cost": 25
 },
 {
  "id": "b-kycklingcurry",
  "builtin": true,
  "name": "Krämig kycklingcurry",
  "category": "middag",
  "servings": 4,
  "time": 30,
  "tags": [
   "mealprep"
  ],
  "ingredients": [
   {
    "amount": 600,
    "unit": "g",
    "name": "kycklingfilé",
    "section": "kott"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "kokosmjölk light (400 ml)",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "msk",
    "name": "röd currypasta",
    "section": "kryddor"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "gul lök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "röd paprika",
    "section": "frukt"
   },
   {
    "amount": 200,
    "unit": "g",
    "name": "frysta haricots verts",
    "section": "frys"
   },
   {
    "amount": 4,
    "unit": "dl",
    "name": "jasminris",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   }
  ],
  "steps": [
   "Koka riset.",
   "Hacka löken och skär paprikan i strimlor. Fräs dem i oljan i 3 min.",
   "Lägg i kycklingen i bitar och stek tills den fått färg.",
   "Rör ner currypastan, häll i kokosmjölken och låt sjuda 10 min. Lägg i bönorna de sista 5 minuterna.",
   "Servera med riset."
  ],
  "nutrition": {
   "kcal": 610,
   "protein": 44,
   "carbs": 75,
   "fat": 14
  },
  "cost": 29
 },
 {
  "id": "b-kottfarssas",
  "builtin": true,
  "name": "Köttfärssås med fullkornspasta",
  "category": "middag",
  "servings": 4,
  "time": 35,
  "tags": [
   "mealprep"
  ],
  "ingredients": [
   {
    "amount": 500,
    "unit": "g",
    "name": "nötfärs 10 %",
    "section": "kott"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "gul lök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "morot",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "klyfta",
    "name": "vitlök",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "burk",
    "name": "krossade tomater",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "msk",
    "name": "tomatpuré",
    "section": "skafferi"
   },
   {
    "amount": 320,
    "unit": "g",
    "name": "fullkornspasta",
    "section": "skafferi"
   },
   {
    "amount": 40,
    "unit": "g",
    "name": "parmesan",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "torkad oregano",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Hacka lök och vitlök och riv moroten. Fräs i oljan några minuter.",
   "Lägg i färsen och bryn den.",
   "Rör ner tomatpuré, krossade tomater och oregano. Låt puttra minst 15 min. Smaka av med salt och peppar.",
   "Koka pastan och servera med såsen och riven parmesan."
  ],
  "nutrition": {
   "kcal": 640,
   "protein": 42,
   "carbs": 64,
   "fat": 22
  },
  "cost": 26
 },
 {
  "id": "b-chili",
  "builtin": true,
  "name": "Chili con carne",
  "category": "middag",
  "servings": 4,
  "time": 40,
  "tags": [
   "mealprep"
  ],
  "ingredients": [
   {
    "amount": 500,
    "unit": "g",
    "name": "nötfärs 10 %",
    "section": "kott"
   },
   {
    "amount": 2,
    "unit": "burk",
    "name": "kidneybönor",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "burk",
    "name": "krossade tomater",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "gul lök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "röd paprika",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "klyfta",
    "name": "vitlök",
    "section": "frukt"
   },
   {
    "amount": 3,
    "unit": "dl",
    "name": "jasminris",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 2,
    "unit": "tsk",
    "name": "spiskummin",
    "section": "bas"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "chilipulver",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt",
    "section": "bas"
   }
  ],
  "steps": [
   "Hacka lök, vitlök och paprika och fräs i oljan.",
   "Lägg i färsen och bryn den. Krydda med spiskummin och chilipulver.",
   "Häll i krossade tomater och sköljda bönor. Låt puttra 20 min och smaka av med salt.",
   "Koka riset och servera chilin med riset."
  ],
  "nutrition": {
   "kcal": 670,
   "protein": 41,
   "carbs": 79,
   "fat": 18
  },
  "cost": 30
 },
 {
  "id": "b-ugnslax",
  "builtin": true,
  "name": "Ugnslax med potatis och citronkvarg",
  "category": "middag",
  "servings": 4,
  "time": 40,
  "tags": [],
  "ingredients": [
   {
    "amount": 600,
    "unit": "g",
    "name": "laxfilé",
    "section": "kott"
   },
   {
    "amount": 1,
    "unit": "kg",
    "name": "potatis",
    "section": "frukt"
   },
   {
    "amount": 400,
    "unit": "g",
    "name": "broccoli",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "citron",
    "section": "frukt"
   },
   {
    "amount": 200,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "knippe",
    "name": "dill",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Sätt ugnen på 200 °C och koka potatisen.",
   "Lägg laxen i en smord ugnsform. Salta, peppra och pressa över lite citron. Baka mitt i ugnen ca 15–18 min.",
   "Ånga broccolin 3–4 min.",
   "Rör ihop kvarg, hackad dill, rivet citronskal, salt och peppar till en sås.",
   "Servera laxen med potatis, broccoli och såsen."
  ],
  "nutrition": {
   "kcal": 590,
   "protein": 44,
   "carbs": 46,
   "fat": 24
  },
  "cost": 45
 },
 {
  "id": "b-tacobowl",
  "builtin": true,
  "name": "Tacobowl med kyckling",
  "category": "middag",
  "servings": 4,
  "time": 30,
  "tags": [
   "mealprep"
  ],
  "ingredients": [
   {
    "amount": 600,
    "unit": "g",
    "name": "kycklingfilé",
    "section": "kott"
   },
   {
    "amount": 1,
    "unit": "påse",
    "name": "tacokrydda",
    "section": "kryddor"
   },
   {
    "amount": 3,
    "unit": "dl",
    "name": "jasminris",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "svarta bönor",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "majs",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "st",
    "name": "tomat",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "avokado",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "dl",
    "name": "tacosås/salsa",
    "section": "kryddor"
   },
   {
    "amount": 200,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   }
  ],
  "steps": [
   "Koka riset.",
   "Skär kycklingen i bitar och stek i oljan. Krydda med tacokryddan och en skvätt vatten.",
   "Skölj bönor och majs. Tärna tomat och avokado.",
   "Bygg skålar med ris, kyckling, bönor, majs, tomat, avokado, salsa och en klick kvarg (i stället för gräddfil)."
  ],
  "nutrition": {
   "kcal": 640,
   "protein": 53,
   "carbs": 76,
   "fat": 12
  },
  "cost": 34
 },
 {
  "id": "b-tonfiskpasta",
  "builtin": true,
  "name": "Tonfiskpasta med tomat",
  "category": "middag",
  "servings": 2,
  "time": 20,
  "tags": [],
  "ingredients": [
   {
    "amount": 200,
    "unit": "g",
    "name": "fullkornspasta",
    "section": "skafferi"
   },
   {
    "amount": 2,
    "unit": "burk",
    "name": "tonfisk i vatten",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "krossade tomater",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "gul lök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "klyfta",
    "name": "vitlök",
    "section": "frukt"
   },
   {
    "amount": 30,
    "unit": "g",
    "name": "parmesan",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Koka pastan.",
   "Hacka lök och vitlök och fräs i oljan.",
   "Häll i krossade tomater och låt sjuda 5 min. Rör ner den avrunna tonfisken och smaka av med salt och peppar.",
   "Blanda med pastan och toppa med riven parmesan."
  ],
  "nutrition": {
   "kcal": 680,
   "protein": 54,
   "carbs": 77,
   "fat": 15
  },
  "cost": 31
 },
 {
  "id": "b-kycklinglar-sotpotatis",
  "builtin": true,
  "name": "Kycklinglår med sötpotatis och fetaost",
  "category": "middag",
  "servings": 4,
  "time": 45,
  "tags": [
   "mealprep"
  ],
  "ingredients": [
   {
    "amount": 800,
    "unit": "g",
    "name": "kycklinglårfilé",
    "section": "kott"
   },
   {
    "amount": 800,
    "unit": "g",
    "name": "sötpotatis",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "rödlök",
    "section": "frukt"
   },
   {
    "amount": 150,
    "unit": "g",
    "name": "fetaost",
    "section": "mejeri"
   },
   {
    "amount": 65,
    "unit": "g",
    "name": "babyspenat",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 2,
    "unit": "tsk",
    "name": "paprikapulver",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Sätt ugnen på 225 °C.",
   "Skala och tärna sötpotatisen och skär löken i klyftor. Blanda med olja, paprikapulver, salt och peppar på en plåt.",
   "Lägg kycklinglåren ovanpå och krydda dem. Rosta ca 30–35 min.",
   "Smula fetaosten över och servera med spenaten."
  ],
  "nutrition": {
   "kcal": 620,
   "protein": 48,
   "carbs": 42,
   "fat": 29
  },
  "cost": 36
 },
 {
  "id": "b-linsgryta",
  "builtin": true,
  "name": "Röd linsgryta med kikärtor",
  "category": "middag",
  "servings": 4,
  "time": 35,
  "tags": [
   "mealprep",
   "vego"
  ],
  "ingredients": [
   {
    "amount": 3,
    "unit": "dl",
    "name": "röda linser",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "kikärtor",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "krossade tomater",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "burk",
    "name": "kokosmjölk light (400 ml)",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "gul lök",
    "section": "frukt"
   },
   {
    "amount": 2,
    "unit": "klyfta",
    "name": "vitlök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "färsk ingefära",
    "section": "frukt"
   },
   {
    "amount": 100,
    "unit": "g",
    "name": "babyspenat",
    "section": "frukt"
   },
   {
    "amount": 3,
    "unit": "dl",
    "name": "jasminris",
    "section": "skafferi"
   },
   {
    "amount": 200,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 2,
    "unit": "tsk",
    "name": "curry",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt",
    "section": "bas"
   }
  ],
  "steps": [
   "Hacka lök och vitlök och fräs i oljan med riven ingefära och curry.",
   "Tillsätt sköljda linser, krossade tomater, kokosmjölk och 3 dl vatten. Koka ca 15 min tills linserna är mjuka.",
   "Rör ner sköljda kikärtor och spenat och låt det bli varmt. Smaka av med salt.",
   "Koka riset och servera grytan med en klick kvarg."
  ],
  "nutrition": {
   "kcal": 690,
   "protein": 32,
   "carbs": 101,
   "fat": 13
  },
  "cost": 23
 },
 {
  "id": "b-omelett",
  "builtin": true,
  "name": "Omelett med skinka, ost och spenat",
  "category": "middag",
  "servings": 1,
  "time": 10,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 3,
    "unit": "st",
    "name": "ägg",
    "section": "mejeri"
   },
   {
    "amount": 50,
    "unit": "g",
    "name": "kokt skinka",
    "section": "kott"
   },
   {
    "amount": 30,
    "unit": "g",
    "name": "riven ost",
    "section": "mejeri"
   },
   {
    "amount": 50,
    "unit": "g",
    "name": "babyspenat",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Vispa äggen med salt och peppar.",
   "Värm oljan i en stekpanna och häll i äggen.",
   "När omeletten nästan har stelnat: lägg skinka, spenat och ost på ena halvan. Vik ihop och låt osten smälta."
  ],
  "nutrition": {
   "kcal": 420,
   "protein": 40,
   "carbs": 3,
   "fat": 28
  },
  "cost": 29
 },
 {
  "id": "b-kycklingwraps",
  "builtin": true,
  "name": "Kycklingwraps med vitlöksdressing",
  "category": "middag",
  "servings": 2,
  "time": 20,
  "tags": [],
  "ingredients": [
   {
    "amount": 300,
    "unit": "g",
    "name": "kycklingfilé",
    "section": "kott"
   },
   {
    "amount": 4,
    "unit": "st",
    "name": "fullkornstortillas",
    "section": "brod"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "röd paprika",
    "section": "frukt"
   },
   {
    "amount": 0.5,
    "unit": "st",
    "name": "gurka",
    "section": "frukt"
   },
   {
    "amount": 50,
    "unit": "g",
    "name": "sallad",
    "section": "frukt"
   },
   {
    "amount": 150,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "klyfta",
    "name": "vitlök",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "olivolja",
    "section": "bas"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "paprikapulver",
    "section": "bas"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Skär kycklingen i strimlor, krydda med paprikapulver, salt och peppar och stek i oljan.",
   "Rör ihop kvarg, pressad vitlök och lite salt till en dressing.",
   "Strimla paprika och gurka.",
   "Fyll tortillorna med sallad, grönsaker, kyckling och dressing och rulla ihop."
  ],
  "nutrition": {
   "kcal": 500,
   "protein": 52,
   "carbs": 47,
   "fat": 10
  },
  "cost": 35
 },
 {
  "id": "b-proteinshake",
  "builtin": true,
  "name": "Proteinshake med banan och jordnötssmör",
  "category": "mellanmal",
  "servings": 1,
  "time": 5,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 3,
    "unit": "dl",
    "name": "mjölk",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "skopa",
    "name": "vassleprotein (30 g)",
    "section": "ovrigt"
   },
   {
    "amount": 1,
    "unit": "st",
    "name": "banan",
    "section": "frukt"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "jordnötssmör",
    "section": "skafferi"
   },
   {
    "amount": 0.5,
    "unit": "dl",
    "name": "havregryn",
    "section": "skafferi"
   }
  ],
  "steps": [
   "Mixa allt slätt i en mixer.",
   "Drick direkt – passar bra efter passet."
  ],
  "nutrition": {
   "kcal": 530,
   "protein": 41,
   "carbs": 54,
   "fat": 15
  },
  "cost": 18
 },
 {
  "id": "b-kvarg-hallon",
  "builtin": true,
  "name": "Kvarg med hallon och mandlar",
  "category": "mellanmal",
  "servings": 1,
  "time": 5,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 250,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "dl",
    "name": "frysta hallon",
    "section": "frys"
   },
   {
    "amount": 15,
    "unit": "g",
    "name": "mandlar",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "honung",
    "section": "skafferi"
   }
  ],
  "steps": [
   "Låt hallonen tina en stund (eller värm dem lätt).",
   "Rör ner hallonen i kvargen och toppa med hackade mandlar och honung."
  ],
  "nutrition": {
   "kcal": 290,
   "protein": 31,
   "carbs": 20,
   "fat": 9
  },
  "cost": 18
 },
 {
  "id": "b-tonfiskrora",
  "builtin": true,
  "name": "Tonfiskröra på knäckebröd",
  "category": "mellanmal",
  "servings": 1,
  "time": 10,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 1,
    "unit": "burk",
    "name": "tonfisk i vatten",
    "section": "skafferi"
   },
   {
    "amount": 50,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 0.25,
    "unit": "st",
    "name": "rödlök",
    "section": "frukt"
   },
   {
    "amount": 4,
    "unit": "st",
    "name": "knäckebröd",
    "section": "brod"
   },
   {
    "amount": null,
    "unit": null,
    "name": "salt och peppar",
    "section": "bas"
   }
  ],
  "steps": [
   "Häll av vattnet från tonfisken.",
   "Blanda tonfisk, kvarg och finhackad rödlök. Smaka av med salt och peppar.",
   "Bred röran på knäckebröden."
  ],
  "nutrition": {
   "kcal": 360,
   "protein": 43,
   "carbs": 35,
   "fat": 2
  },
  "cost": 23
 },
 {
  "id": "b-chokladkvarg",
  "builtin": true,
  "name": "Chokladkvarg med banan",
  "category": "mellanmal",
  "servings": 1,
  "time": 5,
  "tags": [
   "snabb"
  ],
  "ingredients": [
   {
    "amount": 250,
    "unit": "g",
    "name": "kvarg naturell",
    "section": "mejeri"
   },
   {
    "amount": 1,
    "unit": "msk",
    "name": "kakao",
    "section": "skafferi"
   },
   {
    "amount": 1,
    "unit": "tsk",
    "name": "honung",
    "section": "skafferi"
   },
   {
    "amount": 0.5,
    "unit": "st",
    "name": "banan",
    "section": "frukt"
   }
  ],
  "steps": [
   "Rör ner kakao och honung i kvargen tills den är slät.",
   "Toppa med skivad banan. Tips: ställ i kylen en stund så blir den som en pudding."
  ],
  "nutrition": {
   "kcal": 260,
   "protein": 29,
   "carbs": 29,
   "fat": 2
  },
  "cost": 14
 }
];
