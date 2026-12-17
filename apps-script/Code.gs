/**
 * জোনাকি (Jonaki) — Google Apps Script ব্যাকএন্ড
 * ------------------------------------------------
 * ডেটা থাকে এই স্প্রেডশিটের 'fireflies' ট্যাবে।
 * যাত্রা: মূল লাইন (সর্বোচ্চ ৭ শব্দ) + ৬ জন অচেনা মানুষের লাইন (প্রতিটি সর্বোচ্চ ৫ শব্দ)
 *        = মোট ৭ লাইন, ৭টি আলাদা জেলা। শেষ হলে কবিতা-কার্ড।
 *
 * অটো জোনাকি: ধরার মতো মানুষের জোনাকি না থাকলে (বা চাওয়া জেলা থেকে না থাকলে)
 * সিস্টেম নিজে একটা সুন্দর লাইন দিয়ে জোনাকি ছেড়ে দেয় (owner_hash = 'auto'),
 * যাতে কেউ খালি হাতে ফিরে না যায়। আর কোনো জোনাকি ২ মিনিটের বেশি অপেক্ষায়
 * থাকলে বট এক ধাপ এগিয়ে দেয়; ১০ মিনিট পেরিয়ে গেলে বাকি সব লাইন একবারেই
 * পূরণ করে কবিতাটা ফিরিয়ে দেয় — যাতে কারো মন খারাপ না হয়। যাচাই হয়
 * get_mine / stats ডাকে, আর installJonakiTrigger() একবার চালালে প্রতি
 * ৫ মিনিটের time-trigger-এও (সাইটে কেউ না এলেও)।
 *
 * ডিপ্লয়: Deploy → New deployment → Web app
 *   Execute as: Me | Who has access: Anyone
 * তারপর /exec URL-টা ওয়েবসাইটের config.js-এ বসান।
 */

// বাংলাদেশের ৬৪ জেলা (whitelist — এর বাইরের জেলা গ্রহণ করা হবে না)
var DISTRICTS = [
  'ঢাকা','গাজীপুর','নারায়ণগঞ্জ','টাঙ্গাইল','কিশোরগঞ্জ','মানিকগঞ্জ','মুন্সীগঞ্জ','নরসিংদী',
  'ফরিদপুর','গোপালগঞ্জ','মাদারীপুর','রাজবাড়ী','শরীয়তপুর',
  'ময়মনসিংহ','জামালপুর','নেত্রকোণা','শেরপুর',
  'চট্টগ্রাম','কক্সবাজার','কুমিল্লা','ব্রাহ্মণবাড়িয়া','চাঁদপুর','ফেনী','খাগড়াছড়ি',
  'লক্ষ্মীপুর','নোয়াখালী','রাঙামাটি','বান্দরবান',
  'রাজশাহী','বগুড়া','জয়পুরহাট','নওগাঁ','নাটোর','চাঁপাইনবাবগঞ্জ','পাবনা','সিরাজগঞ্জ',
  'খুলনা','বাগেরহাট','চুয়াডাঙ্গা','যশোর','ঝিনাইদহ','কুষ্টিয়া','মাগুরা','মেহেরপুর','নড়াইল','সাতক্ষীরা',
  'বরিশাল','বরগুনা','ভোলা','ঝালকাঠি','পটুয়াখালী','পিরোজপুর',
  'সিলেট','হবিগঞ্জ','মৌলভীবাজার','সুনামগঞ্জ',
  'রংপুর','দিনাজপুর','গাইবান্ধা','কুড়িগ্রাম','লালমনিরহাট','নীলফামারী','পঞ্চগড়','ঠাকুরগাঁও'
];

var MOODS = ['gold', 'green', 'pink', 'blue', 'purple'];
var ROUTES = ['নদী', 'মাঠ', 'শহর'];
var TOTAL_LINES = 7;               // মূল লাইন + ৬ অচেনা = ৭
var CLAIM_MINUTES = 10;            // ধরার পর লাইন যোগ করার সময়সীমা
var REPORT_LIMIT = 3;              // এতবার রিপোর্ট হলে জোনাকি লুকিয়ে যাবে
var STATS_SCAN_ROWS = 2000;        // stats-এর জন্য সাম্প্রতিক এত সারি দেখা হবে
var BOT_DELAY_MINUTES = 2;         // এতক্ষণ অপেক্ষা করলে বট এক ধাপ এগিয়ে দেবে
var BOT_COMPLETE_AFTER_MINUTES = 10; // এতক্ষণ উত্তর না পেলে বাকি সব লাইন একবারেই পূরণ
var BOT_MAX_PER_CALL = 25;         // এক ডাকে সর্বোচ্চ এতগুলো জোনাকি এগোবে
var AUTO_CREATE_HOURLY_CAP = 300;  // ঘণ্টায় সর্বোচ্চ এতগুলো অটো জোনাকি তৈরি হবে

var HEADERS = ['id', 'created_at', 'owner_hash', 'start_district', 'mood', 'status',
  'step', 'route_json', 'lines_json', 'claim_token', 'claimed_at', 'updated_at', 'reports'];

// প্রতি ঘণ্টায় client_id অনুযায়ী সীমা (সাধারণ স্প্যাম ঠেকাতে)
var RATE_LIMITS = { create: 10, claim: 60, add_line: 30, report: 20 };

/* ================= অটো জোনাকির শুরুর লাইন =================
 * প্রতিটি জেলার জন্য ৩টি করে: প্রথমটা জেলার বিখ্যাত জিনিস নিয়ে,
 * বাকিগুলো দোয়া / নীতিবাক্য। প্রতিটি সর্বোচ্চ ৭ শব্দ। */
var AUTO_MESSAGES = {
  'ঢাকা': ['ঢাকার রিকশা আর বিরিয়ানির গন্ধ ভাসুক', 'প্রবাসে থাকা প্রত্যেকটা মানুষ সুখে থাকুক', 'মায়ের দোয়া সবার মাথায় থাকুক'],
  'গাজীপুর': ['গাজীপুরের শালবনে পাখির গান বাজুক', 'কষ্টের পরেই সুখের সকাল আসে', 'সবার ঘরে শান্তি নেমে আসুক'],
  'নারায়ণগঞ্জ': ['নারায়ণগঞ্জের মসলিন বিশ্বজুড়ে নাম করুক', 'শীতলক্ষ্যার হাওয়ায় মন জুড়িয়ে যাক', 'পরিশ্রমী মানুষের ভাগ্য খুলে যাক'],
  'টাঙ্গাইল': ['টাঙ্গাইলের তাঁতের শাড়ি রঙে ভরুক', 'চমচমের মতো মিষ্টি হোক জীবন', 'ধৈর্য ধরলে দুঃখ একদিন কাটে'],
  'কিশোরগঞ্জ': ['কিশোরগঞ্জের হাওরে জল থইথই করুক', 'নৌকার গলুইয়ে বসে গান ধরো', 'আল্লাহ সবার রিজিকে বরকত দিন'],
  'মানিকগঞ্জ': ['পদ্মা-যমুনার মিলনে মন ভরে যাক', 'বালিয়াটির প্রাসাদে ইতিহাস কথা বলুক', 'বাবার হাসি প্রতিটি ঘরে ফিরুক'],
  'মুন্সীগঞ্জ': ['বিক্রমপুরের মাটিতে সোনার ফসল ফলুক', 'পদ্মার ইলিশে পাত ভরে উঠুক', 'দূরের মানুষ নিরাপদে ঘরে ফিরুক'],
  'নরসিংদী': ['নরসিংদীর লটকন গাছে গাছে ঝুলুক', 'মেঘনার পাড়ে বিকেলটা সুন্দর কাটুক', 'সত্যের পথে চললেই শান্তি মেলে'],
  'ফরিদপুর': ['ফরিদপুরের পাটক্ষেতে সোনালি হাসি ফুটুক', 'খেজুরের গুড়ে শীতের পিঠা জমুক', 'মানুষের উপকারেই জীবনের সার্থকতা'],
  'গোপালগঞ্জ': ['মধুমতীর পাড়ে শান্ত বিকেল নামুক', 'টুঙ্গিপাড়ার মাটিতে শান্তি বিরাজ করুক', 'ছোট্ট ভালো কাজও অনেক বড়'],
  'মাদারীপুর': ['আড়িয়াল খাঁর জলে নৌকা ভাসুক', 'মাদারীপুরের খেজুর গুড় মিষ্টি হোক', 'মায়ের মুখের হাসি অমলিন থাকুক'],
  'রাজবাড়ী': ['গোয়ালন্দ ঘাটে ফেরির হর্ন বাজুক', 'পদ্মার ঢেউয়ে দুঃখ ভেসে যাক', 'আশা রাখলে পথ নিজেই খোলে'],
  'শরীয়তপুর': ['পদ্মার পাড়ে কাশফুল দুলতে থাকুক', 'শরীয়তপুরের ধানক্ষেতে হাওয়া খেলুক', 'সবার মনের আশা পূরণ হোক'],
  'ময়মনসিংহ': ['ব্রহ্মপুত্রের পাড়ে গীতিকার সুর বাজুক', 'ময়মনসিংহের মাঠে সবুজ ছেয়ে যাক', 'বই পড়া মানুষ কখনো একা নয়'],
  'জামালপুর': ['জামালপুরের নকশিকাঁথায় ফুল ফুটে উঠুক', 'যমুনার চরে নতুন ঘর উঠুক', 'হাতের কাজে সম্মান লুকিয়ে থাকে'],
  'নেত্রকোণা': ['বিরিশিরির পাহাড়ে মেঘ ছুঁয়ে যাক', 'হাওরের জলে আকাশের ছবি ভাসুক', 'প্রকৃতির কাছে মন শান্ত হয়'],
  'শেরপুর': ['গারো পাহাড়ের কোলে কুয়াশা জমুক', 'মধুটিলার বনে পাখি ডাকতে থাকুক', 'সুস্থ থাকুক প্রতিটি পরিবার'],
  'চট্টগ্রাম': ['চট্টগ্রাম বন্দরে জাহাজের সাইরেন বাজুক', 'পতেঙ্গার সৈকতে সূর্য ডুবতে দেখো', 'মেজবানের মতো উদার হোক মন'],
  'কক্সবাজার': ['বিশ্বের দীর্ঘতম সৈকতে ঢেউ আছড়ে পড়ুক', 'কক্সবাজারের বালিতে পায়ের ছাপ পড়ুক', 'সমুদ্রের মতো বিশাল হোক হৃদয়'],
  'কুমিল্লা': ['কুমিল্লার রসমালাই মুখে দিলেই গলে যাক', 'খাদি কাপড়ে ঐতিহ্য বেঁচে থাকুক', 'মিষ্টি কথায় মন জয় হয়'],
  'ব্রাহ্মণবাড়িয়া': ['তিতাস নদীর পাড়ে সুর বাজুক', 'ব্রাহ্মণবাড়িয়ার ছানামুখী মিষ্টি জমুক', 'গান মানুষের মন ভালো করে'],
  'চাঁদপুর': ['চাঁদপুরের ইলিশের গন্ধে ঘর ভরুক', 'মেঘনার মোহনায় নৌকা সারি বাঁধুক', 'নদীর মতো উদার হতে শেখো'],
  'ফেনী': ['মুহুরী নদীর জলে চাঁদ ভাসুক', 'ফেনীর মাঠে ধানের শীষ দুলুক', 'কঠিন সময়েও হাসি ধরে রেখো'],
  'খাগড়াছড়ি': ['আলুটিলা গুহায় রহস্য লুকিয়ে থাকুক', 'খাগড়াছড়ির পাহাড়ে মেঘের খেলা চলুক', 'পাহাড় শেখায় মাথা উঁচু রাখতে'],
  'লক্ষ্মীপুর': ['লক্ষ্মীপুরের নারিকেল গাছে গাছে ঝুলুক', 'মেঘনার হাওয়ায় প্রাণ জুড়িয়ে যাক', 'গাছ লাগালে ভবিষ্যৎ সবুজ হয়'],
  'নোয়াখালী': ['নিঝুম দ্বীপে হরিণের পাল ছুটুক', 'নোয়াখালীর নারিকেল বাগান সবুজ থাকুক', 'দ্বীপের মানুষের সাহস অটুট থাকুক'],
  'রাঙামাটি': ['কাপ্তাই লেকের জলে পাহাড় ভাসুক', 'রাঙামাটির ঝুলন্ত সেতুতে হাওয়া লাগুক', 'শান্ত জলের মতো মন রাখো'],
  'বান্দরবান': ['নীলগিরির চূড়ায় মেঘ ছুঁয়ে দেখো', 'সাঙ্গু নদী পাথর বেয়ে ছুটুক', 'উঁচুতে উঠলেও মাটি ভুলো না'],
  'রাজশাহী': ['রাজশাহীর আমের গন্ধে গ্রীষ্ম মাতুক', 'রেশমের সুতোয় ঐতিহ্য বোনা হোক', 'পদ্মার পাড়ে সন্ধ্যা নেমে আসুক'],
  'বগুড়া': ['বগুড়ার দইয়ের স্বাদ মুখে লেগে থাকুক', 'মহাস্থানগড়ে ইতিহাসের গল্প শোনা যাক', 'পুরনো দিনের কথা মনে রেখো'],
  'জয়পুরহাট': ['জয়পুরহাটের ধানক্ষেতে সোনা ফলুক', 'আলুর ক্ষেতে কৃষকের হাসি ফুটুক', 'কৃষকের ঘামেই দেশের প্রাণ'],
  'নওগাঁ': ['পাহাড়পুরের বিহারে ইতিহাস ঘুমিয়ে থাকুক', 'নওগাঁর ধানের গোলা ভরে উঠুক', 'জ্ঞানের আলো সব অন্ধকার কাটায়'],
  'নাটোর': ['নাটোরের কাঁচাগোল্লা মুখে মিলিয়ে যাক', 'চলনবিলের জলে পাখি ভেসে বেড়াক', 'বিলের হাওয়ায় মন উদাস হোক'],
  'চাঁপাইনবাবগঞ্জ': ['চাঁপাইনবাবগঞ্জের আমবাগানে মুকুল ধরুক', 'সোনামসজিদের পাশে শান্তি বিরাজ করুক', 'ফলের মতো মিষ্টি হোক ব্যবহার'],
  'পাবনা': ['পাবনার ঘিয়ের গন্ধে রান্না জমুক', 'হার্ডিঞ্জ ব্রিজে ট্রেন ছুটে চলুক', 'সেতুর মতো মানুষে মানুষে যোগ হোক'],
  'সিরাজগঞ্জ': ['সিরাজগঞ্জের তাঁতের শাড়ি রঙিন হোক', 'যমুনার বুকে সেতু দাঁড়িয়ে থাকুক', 'তাঁতির হাতে স্বপ্ন বোনা হয়'],
  'খুলনা': ['সুন্দরবনের গাছে গাছে প্রাণ থাকুক', 'রূপসা নদীর পাড়ে সন্ধ্যা নামুক', 'বাঘের বন রক্ষা করা দায়িত্ব'],
  'বাগেরহাট': ['ষাট গম্বুজ মসজিদে আজান ধ্বনিত হোক', 'বাগেরহাটের খালে নৌকা ভেসে চলুক', 'ঐতিহ্য রক্ষায় সবাই এগিয়ে আসুক'],
  'চুয়াডাঙ্গা': ['চুয়াডাঙ্গার ভুট্টাক্ষেতে হাওয়া দোল খাক', 'মাথাভাঙা নদীর পাড়ে গাছ ছায়া দিক', 'পরিশ্রম কখনো বৃথা যায় না'],
  'যশোর': ['যশোরের খেজুর রসে শীত জমুক', 'গদখালির ফুলে রঙের মেলা বসুক', 'ফুলের মতো সুন্দর হোক মন'],
  'ঝিনাইদহ': ['ঝিনাইদহের মাঠে ধান পেকে উঠুক', 'কপোতাক্ষের পাড়ে কবিতা মনে পড়ুক', 'নদী বাঁচলে গ্রাম বাঁচে'],
  'কুষ্টিয়া': ['কুষ্টিয়ায় লালনের গান বাজতে থাকুক', 'শিলাইদহে রবীন্দ্রনাথের স্মৃতি জাগুক', 'মানুষ ভজলেই সোনার মানুষ হয়'],
  'মাগুরা': ['নবগঙ্গার পাড়ে বিকেলটা কাটুক শান্তিতে', 'মাগুরার খেজুর গুড়ের পায়েস জমুক', 'ছোট শহরেও বড় স্বপ্ন থাকে'],
  'মেহেরপুর': ['মুজিবনগরের মাটিতে ইতিহাসের গর্ব থাকুক', 'আমঝুপির বাগানে পাখি ডাকুক', 'দেশকে ভালোবাসা সবার দায়িত্ব'],
  'নড়াইল': ['চিত্রা নদীর পাড়ে ছবি আঁকা হোক', 'নড়াইলের মাঠে খেলার আনন্দ ছড়াক', 'রঙে রঙে জীবন ভরে উঠুক'],
  'সাতক্ষীরা': ['সাতক্ষীরার আমে গ্রীষ্ম মিষ্টি হোক', 'সুন্দরবনের ধারে চিংড়ি ঘের জমুক', 'উপকূলের মানুষ নিরাপদে থাকুক'],
  'বরিশাল': ['বরিশালের নদীতে নৌকা ভেসে চলুক', 'ভাসমান পেয়ারা বাগানে সবুজ ছড়াক', 'নদীমাতৃক দেশের প্রাণ নদীতেই'],
  'বরগুনা': ['পায়রা নদীর মোহনায় ঢেউ উঠুক', 'বরগুনার সৈকতে ঝিনুক কুড়িয়ে পাও', 'সমুদ্রের হাওয়ায় মন ভালো হোক'],
  'ভোলা': ['ভোলা দ্বীপে মেঘনা ঘিরে থাকুক', 'মহিষের দইয়ে অতিথি আপ্যায়ন জমুক', 'দ্বীপের জীবন সাহসে ভরা'],
  'ঝালকাঠি': ['সুগন্ধা নদীর জলে নৌকা দুলুক', 'ঝালকাঠির পেয়ারা বাগান সবুজ থাকুক', 'নদীর পাড়ে শান্তির ঘর হোক'],
  'পটুয়াখালী': ['কুয়াকাটায় একসাথে সূর্যোদয় সূর্যাস্ত দেখো', 'সাগরকন্যার বুকে ঢেউ খেলতে থাকুক', 'প্রতিটি সকাল নতুন আশা আনুক'],
  'পিরোজপুর': ['বলেশ্বর নদীর পাড়ে হাওয়া বইুক', 'পিরোজপুরের নারিকেল বাগান ছায়া দিক', 'গাছের ছায়ার মতো শান্তি মিলুক'],
  'সিলেট': ['সিলেটের চা বাগানে সবুজ ঢেউ উঠুক', 'প্রবাসী ভাইবোনেরা সুখে থাকুক সবাই', 'চায়ের কাপে গল্প জমে উঠুক'],
  'হবিগঞ্জ': ['হবিগঞ্জের চা বাগানে কুয়াশা নামুক', 'সাতছড়ির বনে পাখির ডাক শোনা যাক', 'হাওরের জলে মাছ লাফিয়ে উঠুক'],
  'মৌলভীবাজার': ['শ্রীমঙ্গলের চায়ের গন্ধে সকাল ভরুক', 'হাকালুকি হাওরে পাখির ঝাঁক উড়ুক', 'সবুজের মাঝে মন হারিয়ে যাক'],
  'সুনামগঞ্জ': ['টাঙ্গুয়ার হাওরে নৌকা ভেসে বেড়াক', 'হাছন রাজার গান হাওরে বাজুক', 'বাউল গানে মনের কথা বলো'],
  'রংপুর': ['রংপুরের শতরঞ্জিতে রঙের বুনন ফুটুক', 'তিস্তার পাড়ে কাশফুল দুলতে থাকুক', 'হাতের বুননে ঐতিহ্য বাঁচে'],
  'দিনাজপুর': ['দিনাজপুরের লিচু গাছে লাল হোক', 'কান্তজিউ মন্দিরে কারুকাজ ঝলমল করুক', 'ধানের গোলা ভরে উঠুক সবার'],
  'গাইবান্ধা': ['যমুনার চরে নতুন ফসল ফলুক', 'গাইবান্ধার মরিচক্ষেতে লাল রঙ ধরুক', 'চরের মানুষের মুখে হাসি ফুটুক'],
  'কুড়িগ্রাম': ['ধরলা নদীর পাড়ে সন্ধ্যা নামুক', 'কুড়িগ্রামের চরে জীবন এগিয়ে চলুক', 'কষ্টের মাঝেও আশা বেঁচে থাকে'],
  'লালমনিরহাট': ['তিস্তা ব্যারেজে জলের গর্জন শোনা যাক', 'লালমনিরহাটের মাঠে ফসল দুলতে থাকুক', 'নদীর জলে সবার উপকার হোক'],
  'নীলফামারী': ['নীলসাগরের জলে আকাশের ছবি ভাসুক', 'সৈয়দপুরের রেললাইনে ট্রেন ছুটুক', 'যাত্রা সবার নিরাপদ হোক'],
  'পঞ্চগড়': ['তেঁতুলিয়ায় কাঞ্চনজঙ্ঘা দেখা যাক ভোরে', 'পঞ্চগড়ের চা বাগান সবুজ থাকুক', 'পাহাড়ের চূড়ার মতো স্বপ্ন বড় হোক'],
  'ঠাকুরগাঁও': ['ঠাকুরগাঁওয়ের আমবাগানে মুকুলের গন্ধ ছড়াক', 'টাঙ্গন নদীর পাড়ে বিকেল কাটুক', 'উত্তরের হাওয়ায় মন সতেজ হোক']
};

/* বটের ধারাবাহিক লাইন — প্রতিটি সর্বোচ্চ ৫ শব্দ */
var CONTINUATION_LINES = [
  'রাত পেরোলেই ভোর আসবে', 'মায়ের দোয়া সাথে আছে', 'নদীর মতো বয়ে চলো',
  'ঘরে ফেরার পথ খোলা', 'আল্লাহ সবার মঙ্গল করুন', 'দুঃখের পরেই সুখ আসে',
  'আশা কখনো ছেড়ো না', 'চাঁদের আলো পথ দেখাক', 'বৃষ্টির পরে রংধনু ওঠে',
  'হৃদয়ে রাখো সবার জন্য ভালোবাসা', 'ছোট্ট আলোতেই অন্ধকার কাটে', 'বাবার হাসি ঘরে ফিরুক',
  'প্রবাসীর চোখে ঘরের স্বপ্ন', 'সত্য কথা মিষ্টি হয়', 'ধৈর্য ধরো, সময় বদলাবে',
  'নদী যেমন সাগরে মেশে', 'মাঠের হাওয়া মন জুড়াক', 'শহরের ভিড়েও মন শান্ত',
  'দোয়া রইলো তোমার জন্য', 'ভালো কাজে মন দাও', 'কষ্টের দিন শেষ হবে',
  'ঘুম ভাঙুক নতুন আশায়', 'তারা জ্বলুক তোমার আকাশে', 'মাটির গন্ধে ঘর মনে পড়ে',
  'পথ হারালেও আলো আছে', 'হাসিমুখে সবাই বাঁচুক', 'অন্যের সুখে সুখ খোঁজো',
  'মন খারাপের রাত কাটুক', 'ভোরের আজানে শান্তি নামুক', 'শিশুর হাসি ঘর ভরুক',
  'বৃদ্ধ মায়ের সেবা করো', 'রিজিকে বরকত নেমে আসুক', 'সুস্থ থাকুক প্রতিটি পরিবার',
  'দূরের মানুষ কাছে আসুক', 'চিঠির মতো খবর আসুক', 'আকাশ ভরা তারা দেখো',
  'নৌকা ভাসুক শান্ত নদীতে', 'ধানক্ষেতে সোনালি হাসি ফুটুক', 'ভালোবাসা ছড়িয়ে পড়ুক সবখানে',
  'আজকের রাত শুভ হোক', 'কাল সকালটা সুন্দর হোক'
];

/* ================= নিষিদ্ধ শব্দের ফিল্টার =================
 * তিন স্তর:
 *  EXACT     — পুরো শব্দ মিললেই আটকাবে (ছোট শব্দ: বাল, ধন, bal, ass, sex…)
 *              তাই ধন্যবাদ / বালিশ / class আটকায় না।
 *  PREFIX    — শব্দ এই মূল দিয়ে শুরু হলেই আটকাবে (চুদ…, fuck…, porn…)
 *  SUBSTRING — শব্দের ভেতরে থাকলেই আটকাবে (লম্বা/অদ্বিতীয় মূল: motherfucker…)
 * এর বাইরে ফাঁক/যতিচিহ্ন দিয়ে ভাঙা রূপ (s e x, f.u.c.k), বাড়তি অক্ষর
 * (sexx, fuuuck) আর leet (s3x, p0rn) — সবই ধরা পড়ে (containsBanned_ দেখুন)।
 * শালা/শালি একা আটকানো হয় না (আত্মীয় বোঝাতেও ব্যবহৃত হয়);
 * শালার বেটা জাতীয় যৌগিক গালি বাক্যাংশ হিসেবে আটকানো হয়। */

var BANNED_EXACT = [
  // বাংলা ছোট গালি/অশ্লীল শব্দ (রূপসহ)
  'বাল', 'বালের', 'বালটা', 'বালছাল', 'ধন', 'ধনের', 'ধোন', 'ধোনের',
  'গুদ', 'গুদের', 'পোদ', 'পোদের', 'নুনু', 'নুনুর', 'ল্যাওড়া', 'লেওড়া',
  'স্তন', 'স্তনের', 'যোনি', 'যোনির', 'লিঙ্গ', 'লিঙ্গের', 'পায়ু', 'বীর্য',
  'শিশ্ন', 'অণ্ডকোষ', 'ভগাঙ্কুর', 'ক্লিটোরিস', 'অর্গাজম',
  // Banglish ছোট রূপ (magic / global / analysis যাতে না আটকায়, তাই exact)
  'bal', 'baler', 'balta', 'dhon', 'dhoner', 'gud', 'guder', 'nunu', 'nunur',
  'magi', 'magir', 'magider', 'randi', 'lund', 'gaand', 'chut',
  // ইংরেজি ছোট শব্দ
  'sex', 'sexy', 'sexier', 'sexiest', 'sexual', 'sexuality', 'sexting',
  'sexchat', 'ass', 'asses', 'tit', 'tits', 'dick', 'dicks', 'cock', 'cocks',
  'cum', 'anal', 'xxx', 'milf', 'dilf', 'bdsm', 'piss', 'prick', 'arse',
  'shit', 'shits', 'shitty', 'shitting', 'semen', 'sperm', 'kinky', 'fetish',
  'spam', 'casino'
];

var BANNED_PREFIX = [
  // বাংলা মূল
  'চুদ', 'চোদ', 'খানকি', 'মাগি', 'হোগা', 'বেশ্যা', 'সেক্স', 'পর্ন',
  'নগ্ন', 'উলঙ্গ', 'ধর্ষণ', 'ধর্ষক', 'যৌন', 'হস্তমৈথুন', 'পায়ুপথ',
  'হারামজাদা', 'হারামি', 'বেজন্মা', 'বানচোদ', 'বাঞ্চোদ', 'মাদারচোদ',
  'মাদারচুদ', 'বোনচোদ', 'গুদমারানি', 'হোগামারা', 'পোদমারা', 'লুচ্চা',
  'কুত্তারবাচ্চা', 'শুয়োরেরবাচ্চা', 'জুয়া',
  // Banglish মূল (magi এখানে নয় — magic আটকে যেত)
  'chud', 'chod', 'khanki', 'hoga', 'banchod', 'madarchod', 'madarchud',
  'behenchod', 'bhosdi', 'chutiya', 'beshya', 'gudmarani', 'hogamara',
  // ইংরেজি মূল
  'fuck', 'porn', 'bitch', 'whore', 'slut', 'cunt', 'pussy', 'boob',
  'nude', 'rape', 'molest', 'pedo', 'erotic', 'horny', 'masturbat',
  'penis', 'vagina', 'vaginal', 'clitoris', 'erection', 'ejaculat',
  'orgasm', 'blowjob', 'handjob', 'footjob', 'threesome', 'gangbang',
  'bukkake', 'hentai', 'onlyfans', 'asshole', 'bastard', 'dickhead',
  'cockhead', 'cumshot', 'cumming', 'stripper', 'striptease',
  'prostitut', 'brothel', 'incest', 'betting'
];

var BANNED_SUBSTRING = [
  'চুদ', 'চোদ', 'খানকি', 'মাগি', 'হোগা', 'বেশ্যা', 'হারামজাদা',
  'fuck', 'porn', 'bitch', 'chud', 'khanki', 'whore', 'slut',
  'penis', 'vagina', 'orgasm', 'horny', 'masturbat', 'blowjob',
  'bullshit', 'casino'
];

// বাক্যাংশ হিসেবে আটকাবে (একা একা শব্দগুলো নির্দোষ হতে পারে)
var BANNED_PHRASES = [
  'বাজি ধরুন', 'শালার বেটা', 'শালার বাচ্চা', 'শালার পো',
  'কুত্তার বাচ্চা', 'শুয়োরের বাচ্চা',
  'shalar beta', 'shalar baccha', 'kuttar baccha'
];

// নির্দোষ শব্দ — এগুলো কখনো আটকাবে না
var FILTER_WHITELIST = [
  'class', 'classes', 'sextant', 'sexton', 'sextet', 'sextets', 'sextuple',
  'shiitake', 'shitake', 'rapeseed', 'pedometer', 'analysis', 'analyst',
  'cucumber', 'magic', 'magical', 'cocktail', 'peacock', 'title', 'bass',
  'passage', 'assassin', 'embarrass', 'therapist', 'grape', 'grapes',
  'ধন্যবাদ', 'বালিশ', 'শালা', 'শালি'
];

/* ===================== প্রবেশদ্বার ===================== */

function doGet(e) {
  // ব্রাউজারে /exec খুললে স্বাস্থ্য-পরীক্ষা + আজকের হিসাব দেখাবে
  var out = { ok: true, service: 'jonaki', time: new Date().toISOString() };
  try { out.stats = getStats_(); } catch (err) { out.stats_error = String(err); }
  return json_(out);
}

function doPost(e) {
  var body;
  try {
    // ফ্রন্টএন্ড text/plain পাঠায় যাতে CORS preflight না লাগে; ভেতরে JSON থাকে
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'ভুল অনুরোধ' });
  }

  // Honeypot: মানুষের চোখে দেখা যায় না এমন ঘর; বট ভরলে চুপচাপ বাদ
  if (body.hp) return json_({ ok: true, ignored: true });

  var action = String(body.action || '');
  try {
    if (RATE_LIMITS[action]) checkRateLimit_(action, String(body.client_id || ''));
    switch (action) {
      case 'create':   return json_(createFirefly_(body));
      case 'claim':    return json_(claimFirefly_(body));
      case 'add_line': return json_(addLine_(body));
      case 'get_mine': return json_(getMine_(body));
      case 'stats':    return json_({ ok: true, stats: getStats_() });
      case 'report':   return json_(reportFirefly_(body));
      default:         return json_({ ok: false, error: 'অজানা action' });
    }
  } catch (err) {
    return json_({ ok: false, error: err.message || String(err) });
  }
}

/* ===================== মূল কাজ ===================== */

function createFirefly_(body) {
  var district = validDistrict_(body.district);
  var mood = MOODS.indexOf(body.mood) >= 0 ? body.mood : 'gold';
  var text = validateText_(body.text, 7, 120);
  var secret = requireSecret_(body.secret);

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet_();
    var now = new Date().toISOString();
    var id = Utilities.getUuid();
    var ownerHash = hashSecret_(secret);
    var route = [{ district: district, via: null }];
    var lines = [{ district: district, text: text, at: now }];
    sheet.appendRow([id, now, ownerHash, district, mood, 'waiting', 1,
      JSON.stringify(route), JSON.stringify(lines), '', '', now, 0]);
    return { ok: true, firefly: publicView_({
      id: id, created_at: now, owner_hash: ownerHash, start_district: district,
      mood: mood, status: 'waiting', step: 1, route: route, lines: lines
    }) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * জোনাকি ধরা। অগ্রাধিকার:
 *  1. মানুষের (manual) অপেক্ষমাণ জোনাকি — from_district দেওয়া থাকলে
 *     শুধু ওই জেলা থেকে শুরু হওয়াটা; ওই জেলার manual না থাকলে
 *     অন্য জেলার manual ধরা হবে না, সরাসরি অটো যাবে।
 *  2. from_district না থাকলে সবচেয়ে পুরনো manual।
 *  3. উপযুক্ত manual না থাকলে অটো জোনাকি তৈরি করে সেটাই ধরিয়ে দেওয়া হয়।
 */
function claimFirefly_(body) {
  var district = validDistrict_(body.district);
  var fromDistrict = '';
  if (body.from_district !== undefined && body.from_district !== null &&
      String(body.from_district).trim() !== '') {
    fromDistrict = validDistrict_(body.from_district);
  }
  var myHash = body.secret ? hashSecret_(String(body.secret)) : '';

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet_();
    var rows = readRows_(sheet);
    var nowMs = Date.now();

    // মানুষের ধরার-যোগ্য জোনাকিগুলো (সারির ক্রমেই সবচেয়ে পুরনো আগে)
    var manual = rows.filter(function (r) {
      if (r.owner_hash === 'auto') return false;
      var claimable = r.status === 'waiting' ||
        (r.status === 'claimed' && claimExpired_(r.claimed_at, nowMs));
      if (!claimable) return false;
      if (myHash && r.owner_hash === myHash) return false;      // নিজেরটা নিজে ধরা যাবে না
      if (r.lines.length >= TOTAL_LINES) return false;
      if (r.route.some(function (s) { return s.district === district; })) return false; // জেলা আগেই আছে
      return true;
    });

    var chosen = null;
    if (fromDistrict) {
      for (var i = 0; i < manual.length; i++) {
        if (manual[i].start_district === fromDistrict) { chosen = manual[i]; break; }
      }
    } else if (manual.length) {
      chosen = manual[0];
    }

    if (chosen) {
      var token = Utilities.getUuid();
      var now = new Date().toISOString();
      updateRow_(sheet, chosen._row, { status: 'claimed', claim_token: token, claimed_at: now, updated_at: now });
      chosen.status = 'claimed';
      var view = publicView_(chosen); // auto: false
      view.claim_token = token; // শুধু যে ধরল, তাকেই দেওয়া হয়
      return { ok: true, firefly: view };
    }

    // উপযুক্ত manual নেই — অটো জোনাকি তৈরি করে ধরিয়ে দাও
    return createAutoFirefly_(sheet, district, fromDistrict);
  } finally {
    lock.releaseLock();
  }
}

/** অটো জোনাকি তৈরি করে সঙ্গে সঙ্গে এই ব্যবহারকারীর হাতে (claimed) দেয়।
 *  lock ধরে থাকা অবস্থায় ডাকতে হবে (claimFirefly_ থেকে)। */
function createAutoFirefly_(sheet, claimerDistrict, fromDistrict) {
  // ঘণ্টায় অটো তৈরির সীমা (বট/স্প্যাম ঠেকাতে)
  var cache = CacheService.getScriptCache();
  var capKey = 'auto_create_' + Math.floor(Date.now() / 3600000);
  var madeThisHour = Number(cache.get(capKey) || 0);
  if (madeThisHour >= AUTO_CREATE_HOURLY_CAP) {
    return { ok: true, firefly: null,
      message: 'এই মুহূর্তে অনেক জোনাকি উড়ছে — একটু পরে আবার চেষ্টা করো।' };
  }

  var message = null;
  var startDistrict;
  if (fromDistrict && fromDistrict !== claimerDistrict) {
    startDistrict = fromDistrict;
  } else {
    // from না থাকলে ঘূর্ণায়মান/এলোমেলো অন্য জেলা; from === নিজের জেলা হলে
    // ওখান থেকে শুরু করলে নিজের জেলা route-এ থেকে যেত, লাইন যোগ করা যেত না —
    // তাই অন্য জেলা বেছে নিয়ে message-এ জানিয়ে দেওয়া হয়।
    startDistrict = pickRandom_(DISTRICTS.filter(function (d) { return d !== claimerDistrict; }));
    if (fromDistrict && fromDistrict === claimerDistrict) {
      message = 'তোমার নিজের জেলা থেকে শুরু করলে তুমি লাইন যোগ করতে পারতে না, তাই জোনাকিটা ' +
        startDistrict + ' থেকে এলো।';
    }
  }

  var now = new Date().toISOString();
  var id = Utilities.getUuid();
  var token = Utilities.getUuid();
  var mood = pickRandom_(MOODS);
  var text = pickRandom_(AUTO_MESSAGES[startDistrict]);
  var route = [{ district: startDistrict, via: null }];
  var lines = [{ district: startDistrict, text: text, at: now }];
  sheet.appendRow([id, now, 'auto', startDistrict, mood, 'claimed', 1,
    JSON.stringify(route), JSON.stringify(lines), token, now, now, 0]);
  cache.put(capKey, String(madeThisHour + 1), 3600);

  var view = publicView_({
    id: id, created_at: now, owner_hash: 'auto', start_district: startDistrict,
    mood: mood, status: 'claimed', step: 1, route: route, lines: lines
  }); // auto: true
  view.claim_token = token;
  var out = { ok: true, firefly: view };
  if (message) out.message = message;
  return out;
}

function addLine_(body) {
  var district = validDistrict_(body.district);
  var text = validateText_(body.text, 5, 90);
  var via = ROUTES.indexOf(body.via) >= 0 ? body.via : 'মাঠ';
  var id = String(body.id || '');
  var token = String(body.claim_token || '');

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet_();
    var rows = readRows_(sheet);
    var r = findById_(rows, id);
    if (!r) throw new Error('জোনাকিটা পাওয়া গেল না');
    if (r.status !== 'claimed' || !token || r.claim_token !== token) {
      throw new Error('এই জোনাকিটা এখন তোমার হাতে নেই');
    }
    if (claimExpired_(r.claimed_at, Date.now())) {
      updateRow_(sheet, r._row, { status: 'waiting', claim_token: '', claimed_at: '' });
      throw new Error('সময় শেষ — জোনাকিটা আবার উড়ে গেছে');
    }
    if (r.route.some(function (s) { return s.district === district; })) {
      throw new Error('এই জেলা দিয়ে জোনাকিটা আগেই ঘুরে গেছে');
    }

    var now = new Date().toISOString();
    r.route.push({ district: district, via: via });
    r.lines.push({ district: district, text: text, at: now });
    var done = r.lines.length >= TOTAL_LINES;
    updateRow_(sheet, r._row, {
      status: done ? 'complete' : 'waiting',
      step: r.lines.length,
      route_json: JSON.stringify(r.route),
      lines_json: JSON.stringify(r.lines),
      claim_token: '', claimed_at: '', updated_at: now
    });
    r.status = done ? 'complete' : 'waiting';
    r.step = r.lines.length;
    return { ok: true, firefly: publicView_(r), complete: done };
  } finally {
    lock.releaseLock();
  }
}

function getMine_(body) {
  var secret = requireSecret_(body.secret);
  progressBots_(); // নিজের জোনাকি আটকে থাকলে এক ধাপ এগিয়ে যাক
  var myHash = hashSecret_(secret);
  var sheet = getSheet_();
  var rows = readRows_(sheet);
  var mine = rows.filter(function (r) { return r.owner_hash === myHash; });
  if (body.id) mine = mine.filter(function (r) { return r.id === String(body.id); });
  mine = mine.slice(-5).reverse(); // সর্বশেষ ৫টা
  return { ok: true, fireflies: mine.map(publicView_) };
}

function reportFirefly_(body) {
  var id = String(body.id || '');
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet_();
    var r = findById_(readRows_(sheet), id);
    if (!r) throw new Error('জোনাকিটা পাওয়া গেল না');
    var reports = (Number(r.reports) || 0) + 1;
    var patch = { reports: reports, updated_at: new Date().toISOString() };
    if (reports >= REPORT_LIMIT && r.status !== 'complete') {
      patch.status = 'hidden';
      patch.claim_token = '';
      patch.claimed_at = '';
    }
    updateRow_(sheet, r._row, patch);
    return { ok: true, reports: reports };
  } finally {
    lock.releaseLock();
  }
}

/**
 * বটের অগ্রগতি (Hasan-এর নিয়ম): অপেক্ষমাণ (বা মেয়াদ-শেষ claimed) জোনাকি
 * BOT_DELAY_MINUTES-এর বেশি থেমে থাকলে এক ধাপ এগিয়ে দেয়, যাতে আসল
 * মানুষের উত্তর আগে সুযোগ পায়। কিন্তু শেষ হালনাগাদের পর
 * BOT_COMPLETE_AFTER_MINUTES (১০ মিনিট) পেরিয়ে গেলে বাকি সব লাইন
 * একবারেই পূরণ করে কবিতাটা সম্পূর্ণ করে দেয় — কারো মেসেজ যেন উত্তর
 * ছাড়া পড়ে না থাকে। কারো হাতে ধরা (মেয়াদ বাকি) / complete / hidden
 * জোনাকি ছোঁয়া হয় না। ডাকা হয় get_mine / stats থেকে এবং
 * botProgressTrigger() time-trigger থেকে (ওগুলো lock ধরে না)।
 */
function progressBots_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet_();
    var rows = readRows_(sheet);
    var nowMs = Date.now();
    var delayMs = BOT_DELAY_MINUTES * 60 * 1000;
    var completeMs = BOT_COMPLETE_AFTER_MINUTES * 60 * 1000;

    // আজ (ঢাকার তারিখে) যেসব জেলা ইতিমধ্যে জ্বলেছে — বট সম্ভব হলে
    // নতুন জেলা বেছে নেবে, যাতে মানচিত্রে বেশি জেলা জ্বলে।
    var todayDhaka = Utilities.formatDate(new Date(), 'Asia/Dhaka', 'yyyy-MM-dd');
    var litToday = {};
    rows.forEach(function (r) {
      if (!r.created_at) return;
      var created = Utilities.formatDate(new Date(r.created_at), 'Asia/Dhaka', 'yyyy-MM-dd');
      if (created !== todayDhaka) return;
      r.route.forEach(function (s) { if (s.district) litToday[s.district] = true; });
    });

    var eligible = rows.filter(function (r) {
      var waiting = r.status === 'waiting' ||
        (r.status === 'claimed' && claimExpired_(r.claimed_at, nowMs));
      if (!waiting) return false;
      if (r.lines.length < 1 || r.lines.length >= TOTAL_LINES) return false;
      var updatedMs = new Date(r.updated_at || r.created_at).getTime();
      if (isNaN(updatedMs)) return false;
      return (nowMs - updatedMs) > delayMs;
    }).sort(function (a, b) {
      return new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime();
    });

    var progressed = 0;
    for (var i = 0; i < eligible.length && progressed < BOT_MAX_PER_CALL; i++) {
      var r = eligible[i];
      var ageMs = nowMs - new Date(r.updated_at || r.created_at).getTime();
      // ১০ মিনিট পেরোলে বাকি সব লাইন একবারেই; নইলে মাত্র এক ধাপ।
      var target = ageMs > completeMs ? TOTAL_LINES : r.lines.length + 1;
      var added = 0;
      while (r.lines.length < target) {
        var inRoute = {};
        r.route.forEach(function (s) { inRoute[s.district] = true; });
        var candidates = DISTRICTS.filter(function (d) { return !inRoute[d]; });
        if (!candidates.length) break;
        var fresh = candidates.filter(function (d) { return !litToday[d]; });
        var district = pickRandom_(fresh.length ? fresh : candidates);

        var existingTexts = {};
        r.lines.forEach(function (l) { existingTexts[l.text] = true; });
        // সম্ভব হলে ওই জেলার নিজের বার্তা (৫ শব্দের মধ্যে হলে), নইলে ধারাবাহিক লাইন।
        var districtPool = (AUTO_MESSAGES[district] || []).filter(function (t) {
          return !existingTexts[t] && t.split(/\s+/).filter(Boolean).length <= 5;
        });
        var pool = CONTINUATION_LINES.filter(function (t) { return !existingTexts[t]; });
        var text = districtPool.length ? pickRandom_(districtPool)
          : pickRandom_(pool.length ? pool : CONTINUATION_LINES);

        var now = new Date().toISOString();
        r.route.push({ district: district, via: pickRandom_(ROUTES) });
        r.lines.push({ district: district, text: text, at: now });
        litToday[district] = true;
        added++;
      }
      if (!added) continue;
      var done = r.lines.length >= TOTAL_LINES;
      updateRow_(sheet, r._row, {
        status: done ? 'complete' : 'waiting',
        step: r.lines.length,
        route_json: JSON.stringify(r.route),
        lines_json: JSON.stringify(r.lines),
        claim_token: '', claimed_at: '', updated_at: new Date().toISOString()
      });
      progressed++;
    }
    return progressed;
  } finally {
    lock.releaseLock();
  }
}

/** Time-trigger-এর handler: সাইটে কেউ না এলেও প্রতি ৫ মিনিটে বট এগোবে। */
function botProgressTrigger() {
  progressBots_();
}

/**
 * একবার চালালেই যথেষ্ট: Apps Script editor থেকে এই function-টা Run করুন।
 * botProgressTrigger-এর পুরনো trigger মুছে নতুন ৫-মিনিটের trigger বসায়
 * (বারবার চালালেও একটাই থাকবে)।
 */
function installJonakiTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'botProgressTrigger') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  ScriptApp.newTrigger('botProgressTrigger')
    .timeBased()
    .everyMinutes(5)
    .create();
  return 'জোনাকির ৫-মিনিটের trigger চালু হয়েছে ✦';
}

/** stats চাওয়ার আগে আটকে থাকা জোনাকিগুলোকে এক ধাপ এগিয়ে দাও */
function getStats_() {
  progressBots_();
  return computeStats_();
}

function computeStats_() {
  var sheet = getSheet_();
  var lastRow = sheet.getLastRow();
  var total = Math.max(0, lastRow - 1);
  var lit = {};    // আজ তৈরি জোনাকিদের route-এর জেলা
  var active = {}; // অপেক্ষমাণ/ধরা জোনাকিদের route-এর জেলা (তারিখ যাই হোক)
  if (total > 0) {
    var startRow = Math.max(2, lastRow - STATS_SCAN_ROWS + 1);
    var values = sheet.getRange(startRow, 1, lastRow - startRow + 1, HEADERS.length).getValues();
    var todayDhaka = Utilities.formatDate(new Date(), 'Asia/Dhaka', 'yyyy-MM-dd');
    values.forEach(function (v) {
      var route = parseJson_(v[7], []);
      var created = v[1] ? Utilities.formatDate(new Date(v[1]), 'Asia/Dhaka', 'yyyy-MM-dd') : '';
      if (created === todayDhaka) {
        route.forEach(function (s) { if (s.district) lit[s.district] = true; });
      }
      var status = String(v[5]);
      if (status === 'waiting' || status === 'claimed') {
        route.forEach(function (s) { if (s.district) active[s.district] = true; });
      }
    });
  }
  return {
    lit_districts_tonight: Object.keys(lit).length,
    total_districts: DISTRICTS.length,
    total_fireflies: total,
    lit_districts: DISTRICTS.filter(function (d) { return lit[d]; }),
    active_districts: DISTRICTS.filter(function (d) { return active[d]; })
  };
}

/* ===================== সাহায্যকারী ===================== */

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('fireflies');
  if (!sheet) {
    sheet = ss.insertSheet('fireflies');
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readRows_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  return values.map(function (v, i) {
    return {
      _row: i + 2,
      id: String(v[0]), created_at: iso_(v[1]), owner_hash: String(v[2]),
      start_district: String(v[3]), mood: String(v[4]), status: String(v[5]),
      step: Number(v[6]) || 0,
      route: parseJson_(v[7], []), lines: parseJson_(v[8], []),
      claim_token: String(v[9] || ''), claimed_at: iso_(v[10]),
      updated_at: iso_(v[11]), reports: Number(v[12]) || 0
    };
  }).filter(function (r) { return r.id; });
}

function updateRow_(sheet, rowNumber, patch) {
  Object.keys(patch).forEach(function (key) {
    var col = HEADERS.indexOf(key) + 1;
    if (col > 0) sheet.getRange(rowNumber, col).setValue(patch[key]);
  });
}

function findById_(rows, id) {
  for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i];
  return null;
}

/** বাইরে পাঠানোর মতো রূপ — owner_hash / claim_token কখনোই নয় */
function publicView_(r) {
  return {
    id: r.id,
    created_at: r.created_at,
    start_district: r.start_district,
    mood: r.mood,
    status: r.status,
    step: r.lines ? r.lines.length : r.step,
    total_lines: TOTAL_LINES,
    route: r.route,
    lines: r.lines,
    auto: r.owner_hash === 'auto'
  };
}

function validDistrict_(d) {
  d = String(d || '').trim();
  if (DISTRICTS.indexOf(d) < 0) throw new Error('সঠিক জেলা বেছে নাও');
  return d;
}

function pickRandom_(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function validateText_(text, maxWords, maxChars) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('কিছু লিখো');
  if (text.length > maxChars) throw new Error('লেখাটা বেশি লম্বা');
  var words = text.split(' ').filter(Boolean);
  if (words.length > maxWords) throw new Error('সর্বোচ্চ ' + maxWords + ' শব্দ লেখা যাবে');
  if (/https?:\/\/|www\./i.test(text)) throw new Error('লিংক দেওয়া যাবে না');
  if (text.replace(/\D/g, '').length >= 11) throw new Error('ফোন নম্বর দেওয়া যাবে না');
  if (containsBanned_(text)) {
    throw new Error('এই লেখাটা দেওয়া যাবে না — সুন্দর করে লিখো');
  }
  return text;
}

/* ---------- নিষিদ্ধ শব্দ যাচাই ---------- */

/** তুলনার জন্য স্বাভাবিক রূপ: ছোট হাতের অক্ষর, leet (s3x→sex, p0rn→porn),
 *  zero-width বাদ, য়/ড়-এর নুক্তা বাদ, দীর্ঘ স্বরচিহ্ন ছোট রূপে (ী→ি, ূ→ু) */
function normalizeForFilter_(text) {
  var s = String(text).toLowerCase();
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/\u09BC/g, '');                    // নুক্তা: য়→য, ড়→ড
  s = s.replace(/\u09C0/g, '\u09BF');              // ী → ি
  s = s.replace(/\u09C2/g, '\u09C1');              // ূ → ু
  s = s.replace(/\u0988/g, '\u0987');              // ঈ → ই
  s = s.replace(/\u098A/g, '\u0989');              // ঊ → উ
  var leet = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' };
  s = s.replace(/[013457@$]/g, function (c) { return leet[c]; });
  return s;
}

/** পরপর একই অক্ষরের পুনরাবৃত্তি একটায় নামানো: sexx→sex, fuuuck→fuck */
function collapseRepeats_(s) {
  return s.replace(/(.)\1+/g, '$1');
}

function hasRepeatRun_(s) {
  return /(.)\1/.test(s);
}

function filterTokens_(text) {
  return normalizeForFilter_(text)
    .split(/[^a-z\u0980-\u09FF]+/)
    .filter(Boolean);
}

function containsBanned_(text) {
  var tokens = filterTokens_(text);
  if (!tokens.length) return false;

  var whitelist = {};
  FILTER_WHITELIST.forEach(function (w) { whitelist[normalizeForFilter_(w)] = true; });

  // বাক্যাংশ (শালার বেটা, বাজি ধরুন…)
  var joined = ' ' + tokens.join(' ') + ' ';
  for (var p = 0; p < BANNED_PHRASES.length; p++) {
    var phrase = ' ' + filterTokens_(BANNED_PHRASES[p]).join(' ') + ' ';
    if (joined.indexOf(phrase) >= 0) return true;
  }

  // শব্দভিত্তিক যাচাই
  var lists = [
    { words: BANNED_EXACT, type: 'exact' },
    { words: BANNED_PREFIX, type: 'prefix' },
    { words: BANNED_SUBSTRING, type: 'substring' }
  ];
  var normalizedLists = lists.map(function (list) {
    return {
      type: list.type,
      words: list.words.map(function (w) {
        var n = normalizeForFilter_(w);
        return { word: n, collapsed: collapseRepeats_(n), hasRepeat: hasRepeatRun_(n) };
      })
    };
  });

  for (var t = 0; t < tokens.length; t++) {
    var token = tokens[t];
    if (whitelist[token]) continue;
    var collapsedToken = collapseRepeats_(token);
    for (var l = 0; l < normalizedLists.length; l++) {
      var list = normalizedLists[l];
      for (var w = 0; w < list.words.length; w++) {
        var banned = list.words[w];
        if (list.type === 'exact') {
          // বাড়তি অক্ষরসহ রূপও ধরো (sexx), কিন্তু ছোট নির্দোষ শব্দ নয়
          // (as ≠ ass, bob ≠ boob — দৈর্ঘ্যের শর্ত সেটাই ঠেকায়)
          if (token === banned.word) return true;
          if (collapsedToken === banned.collapsed && token.length >= banned.word.length) return true;
        } else if (list.type === 'prefix') {
          if (token.indexOf(banned.word) === 0) return true;
          if (!banned.hasRepeat && token.length >= banned.word.length &&
              collapsedToken.indexOf(banned.collapsed) === 0) return true;
        } else { // substring
          if (token.indexOf(banned.word) >= 0) return true;
          if (!banned.hasRepeat && token.length >= banned.word.length &&
              collapsedToken.indexOf(banned.collapsed) >= 0) return true;
        }
      }
    }
  }

  /* ফাঁক/যতিচিহ্ন দিয়ে ভাঙা রূপ: s e x, f.u.c.k, চু দি, fu ck…
   * সব শব্দ জোড়া দিয়ে (compact) খোঁজা হয়, তবে মিলটা শব্দের সীমানা
   * থেকে শুরু হতে হবে এবং ভাঙা টুকরোগুলো ছোট হতে হবে — নইলে
   * "খান কি খাবেন" (খানকি) বা "মা গিলে খায়" (মাগি) আটকে যেত। */
  var collapsedTokens = tokens.map(collapseRepeats_);
  var compact = collapsedTokens.join('');
  var starts = [], ends = [], pos = 0;
  collapsedTokens.forEach(function (ct) {
    starts.push(pos); pos += ct.length; ends.push(pos);
  });

  for (var l2 = 0; l2 < normalizedLists.length; l2++) {
    var list2 = normalizedLists[l2];
    for (var w2 = 0; w2 < list2.words.length; w2++) {
      var banned2 = list2.words[w2];
      var needle = banned2.collapsed;
      if (needle.length < 2) continue;
      var idx = compact.indexOf(needle);
      while (idx >= 0) {
        var startIdx = starts.indexOf(idx);
        if (startIdx >= 0) {
          var endPos = idx + needle.length;
          var endIdx = startIdx;
          while (endIdx < ends.length && ends[endIdx] < endPos) endIdx++;
          var spans = endIdx - startIdx + 1;
          if (spans >= 2 && endIdx < ends.length) {
            var endAtBoundary = ends[endIdx] === endPos;
            if (list2.type === 'exact' && !endAtBoundary) {
              // বালিশে-র ভেতরে বাল — নির্দোষ
            } else {
              var spanned = tokens.slice(startIdx, endIdx + 1);
              var allShort = spanned.every(function (x) { return x.length <= 2; });
              var anySingle = spanned.some(function (x) { return x.length === 1; });
              var originalLength = spanned.reduce(function (sum, x) { return sum + x.length; }, 0);
              if ((allShort || anySingle) && originalLength >= banned2.word.length) return true;
            }
          }
        }
        idx = compact.indexOf(needle, idx + 1);
      }
    }
  }
  return false;
}

function requireSecret_(secret) {
  secret = String(secret || '');
  if (secret.length < 16 || secret.length > 200) throw new Error('গোপন কোড ঠিক নেই');
  return secret;
}

/** মালিকের গোপন কোড সরাসরি রাখা হয় না — শুধু SHA-256 হ্যাশ */
function hashSecret_(secret) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret, Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    var v = (b + 256) % 256;
    return ('0' + v.toString(16)).slice(-2);
  }).join('');
}

function claimExpired_(claimedAt, nowMs) {
  if (!claimedAt) return true;
  var t = new Date(claimedAt).getTime();
  return isNaN(t) || (nowMs - t) > CLAIM_MINUTES * 60 * 1000;
}

function checkRateLimit_(action, clientId) {
  if (!clientId || clientId.length > 100) throw new Error('client_id ঠিক নেই');
  var cache = CacheService.getScriptCache();
  var key = 'rl_' + action + '_' + clientId;
  var count = Number(cache.get(key) || 0) + 1;
  if (count > RATE_LIMITS[action]) throw new Error('একটু ধীরে — কিছুক্ষণ পরে আবার চেষ্টা করো');
  cache.put(key, String(count), 3600);
}

function parseJson_(value, fallback) {
  try { return JSON.parse(value); } catch (e) { return fallback; }
}

function iso_(value) {
  if (!value) return '';
  var d = new Date(value);
  return isNaN(d.getTime()) ? String(value) : d.toISOString();
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
