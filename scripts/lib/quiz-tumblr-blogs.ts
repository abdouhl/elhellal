/**
 * The quiz's Tumblr blogs, one per language (scripts/quiz-tumblr.ts posts to them, admin → Quiz → Tumblr runs it).
 * To add a language: create the blog on the same Tumblr account, add its entry here, and its facts in
 * quiz-tumblr-facts.ts (or set perDay.fact to 0).
 */
type Kind = 'poll' | 'picture' | 'year' | 'fact' | 'daily';
export interface QuizBlog {
    blog: string;
    /** Where most readers are: posting hours are in this zone. */
    timeZone: string;
    from: string;
    to: string;
    perDay: Record<Kind, number>;
    /** Also ask what mostly Arab readers know (NICHE below, and the rows that exist only in some languages). */
    regional?: boolean;
    /** The bank keeps Arabic «quotes» in places: this language's own marks. */
    quotes: (s: string) => string;
    text: {
        answer: string[]; photo: string; altFlag: string; altPlace: string;
        yearTitle: string; yearAsk: string; yearLink: string;
        factLink: Record<'geo' | 'sci' | 'hist' | 'gen' | 'lit', string>;
        dailyTitle: string; dailyBody: string; dailyTeaser: string; dailyLink: string;
    };
    /** Per post type, plus per quiz category. */
    tags: Record<Kind, string[]> & Partial<Record<string, string[]>>;
}

/** Tested on the English version of a question, whatever the blog's language: left out unless `regional`. */
export const NICHE =
    /\b(Arabs?|Arabic|Islam\w*|Muslims?|Hijri|Ramadan|poetic|metre|surah|Qur'?an\w*|hadith|caliph\w*|Prophet\w*|al-[a-z]\w+|ibn|Andalus\w*|Umm? K[au]l\w+|Numidian?|Saudi|Ahly|Zamalek|Maqam|Cairo University|Mahfouz|Taha Hussein|Almohad\w*|Almoravid\w*|Free Officers|oppressors|Hamdanid\w*|Umayyad\w*|Abbasid\w*|Fatimid\w*|Mamluk\w*|Ayyubid\w*|Saladin|Baghdad|Ramallah|Zahra|Naksa|Dhu|Camp David|(Omani|Egyptian|Algerian|Iraqi|Syrian|Sudanese|Tunisian|Moroccan|Lebanese|Palestinian|Kuwaiti) (novel|poet|writer|author|singer|film|artist|painter|president|king)\w*|Mauritania's|mandate)\b/i;

export const QUIZ_BLOGS: Partial<Record<string, QuizBlog>> = {
    en: {
        blog: 'hellalquiz',
        timeZone: 'America/New_York',
        from: '11:00',
        to: '22:30',
        perDay: { poll: 2, picture: 1, year: 1, fact: 1, daily: 1 },
        quotes: (s) => s.replace(/«\s*/g, '“').replace(/\s*»/g, '”').replace(/"([^"]+)"/g, '“$1”'),
        text: {
            answer: ['Vote first, then check the answer →', 'Locked in? See the answer →', 'The answer is here →'],
            photo: 'Photo',
            altFlag: 'A national flag. Which country is it?',
            altPlace: 'A photo of a famous landmark. Which one is it?',
            yearTitle: 'Guess the year',
            yearAsk: 'Put your guess in the replies before you look it up. Closest one gets bragging rights.',
            yearLink: 'Check your guess →',
            factLink: { geo: 'More geography trivia →', sci: 'More science trivia →', hist: 'More history trivia →', gen: 'More trivia →', lit: 'More book trivia →' },
            dailyTitle: 'Daily challenge',
            dailyBody: 'Ten questions, the same ten for everyone. Play, then reblog with your score.',
            dailyTeaser: 'One of today’s:',
            dailyLink: 'Play today’s challenge (free, no sign-up) →',
        },
        tags: {
            poll: ['trivia', 'polls', 'tumblr polls', 'quiz'],
            picture: ['trivia', 'polls', 'quiz'],
            year: ['trivia', 'guess the year', 'quiz'],
            fact: ['fun facts', 'did you know', 'trivia'],
            daily: ['daily challenge', 'trivia', 'quiz', 'daily quiz', 'games'],
            geo: ['geography'], sci: ['science'], hist: ['history'], gen: ['general knowledge'], lit: ['literature', 'booklr', 'books'],
            flag: ['flags', 'vexillology', 'geography'], place: ['landmarks', 'travel', 'geography'],
        },
    },
    ar: {
        blog: 'hellalquiz-ar',
        timeZone: 'Asia/Riyadh',
        from: '12:00',
        to: '23:30',
        perDay: { poll: 2, picture: 1, year: 1, fact: 1, daily: 1 },
        regional: true,
        quotes: (s) => s,
        text: {
            answer: ['صوّت أولًا، ثم تحقق من الإجابة ←', 'اخترت؟ شاهد الإجابة ←', 'الإجابة هنا ←'],
            photo: 'الصورة',
            altFlag: 'علم دولة. ما هي؟',
            altPlace: 'صورة معلم مشهور. ما هو؟',
            yearTitle: 'خمّن السنة',
            yearAsk: 'اكتب تخمينك في الردود قبل أن تبحث. الأقرب له حق التباهي.',
            yearLink: 'تحقق من تخمينك ←',
            factLink: { geo: 'المزيد من أسئلة الجغرافيا ←', sci: 'المزيد من أسئلة العلوم ←', hist: 'المزيد من أسئلة التاريخ ←', gen: 'المزيد من الأسئلة ←', lit: 'المزيد من أسئلة الأدب ←' },
            dailyTitle: 'تحدي اليوم',
            dailyBody: 'عشرة أسئلة، نفسها للجميع. العب ثم أعد نشر التدوينة مع نتيجتك.',
            dailyTeaser: 'من أسئلة اليوم:',
            dailyLink: 'العب تحدي اليوم (مجانًا وبلا تسجيل) ←',
        },
        tags: {
            poll: ['أسئلة', 'استطلاع', 'سؤال وجواب', 'ثقافة عامة', 'polls'],
            picture: ['أسئلة', 'استطلاع', 'ثقافة عامة', 'polls'],
            year: ['خمن السنة', 'أسئلة', 'ثقافة عامة'],
            fact: ['هل تعلم', 'معلومات', 'ثقافة عامة'],
            daily: ['تحدي اليوم', 'أسئلة', 'اختبار', 'ألعاب', 'ثقافة عامة'],
            geo: ['جغرافيا'], sci: ['علوم'], hist: ['تاريخ'], gen: ['معلومات عامة'], lit: ['أدب', 'كتب'],
            flag: ['أعلام', 'جغرافيا'], place: ['معالم', 'سفر', 'جغرافيا'],
        },
    },
    es: {
        blog: 'hellalquiz-es',
        timeZone: 'America/Mexico_City',
        from: '11:00',
        to: '22:00',
        perDay: { poll: 2, picture: 1, year: 1, fact: 1, daily: 1 },
        quotes: (s) => s,
        text: {
            answer: ['Vota primero y luego mira la respuesta →', '¿Ya elegiste? Mira la respuesta →', 'La respuesta está aquí →'],
            photo: 'Foto',
            altFlag: 'Una bandera nacional. ¿De qué país es?',
            altPlace: 'Foto de un monumento famoso. ¿Cuál es?',
            yearTitle: 'Adivina el año',
            yearAsk: 'Deja tu respuesta en los comentarios antes de buscarlo. Quien más se acerque puede presumir.',
            yearLink: 'Comprueba tu respuesta →',
            factLink: { geo: 'Más trivia de geografía →', sci: 'Más trivia de ciencia →', hist: 'Más trivia de historia →', gen: 'Más trivia →', lit: 'Más trivia de literatura →' },
            dailyTitle: 'Reto diario',
            dailyBody: 'Diez preguntas, las mismas para todo el mundo. Juega y rebloguea con tu puntuación.',
            dailyTeaser: 'Una de las de hoy:',
            dailyLink: 'Juega el reto de hoy (gratis y sin registro) →',
        },
        tags: {
            poll: ['trivia', 'encuesta', 'encuestas', 'cultura general', 'polls'],
            picture: ['trivia', 'encuesta', 'cultura general', 'polls'],
            year: ['adivina el año', 'trivia', 'cultura general'],
            fact: ['datos curiosos', 'curiosidades', 'sabías que'],
            daily: ['reto diario', 'trivia', 'quiz', 'juegos', 'cultura general'],
            geo: ['geografía'], sci: ['ciencia'], hist: ['historia'], gen: ['cultura general'], lit: ['literatura', 'libros'],
            flag: ['banderas', 'geografía'], place: ['monumentos', 'viajes', 'geografía'],
        },
    },
    fr: {
        blog: 'hellalquiz-fr',
        timeZone: 'Europe/Paris',
        from: '11:00',
        to: '22:30',
        perDay: { poll: 2, picture: 1, year: 1, fact: 1, daily: 1 },
        quotes: (s) => s,
        text: {
            answer: ['Votez d’abord, puis vérifiez la réponse →', 'C’est voté ? Voir la réponse →', 'La réponse est ici →'],
            photo: 'Photo',
            altFlag: 'Un drapeau national. De quel pays ?',
            altPlace: 'Photo d’un monument célèbre. Lequel ?',
            yearTitle: 'Devinez l’année',
            yearAsk: 'Donnez votre réponse en commentaire avant de chercher. Le plus proche aura le droit de se vanter.',
            yearLink: 'Vérifiez votre réponse →',
            factLink: { geo: 'Plus de questions de géographie →', sci: 'Plus de questions de sciences →', hist: 'Plus de questions d’histoire →', gen: 'Plus de questions →', lit: 'Plus de questions de littérature →' },
            dailyTitle: 'Défi du jour',
            dailyBody: 'Dix questions, les mêmes pour tout le monde. Jouez, puis rebloguez avec votre score.',
            dailyTeaser: 'Une de celles du jour :',
            dailyLink: 'Jouer au défi du jour (gratuit, sans inscription) →',
        },
        tags: {
            poll: ['quiz', 'sondage', 'culture générale', 'questions', 'polls'],
            picture: ['quiz', 'sondage', 'culture générale', 'polls'],
            year: ['devinez l’année', 'quiz', 'culture générale'],
            fact: ['le saviez-vous', 'anecdotes', 'culture générale'],
            daily: ['défi du jour', 'quiz', 'jeux', 'culture générale'],
            geo: ['géographie'], sci: ['sciences'], hist: ['histoire'], gen: ['culture générale'], lit: ['littérature', 'livres', 'booklr français'],
            flag: ['drapeaux', 'géographie'], place: ['monuments', 'voyage', 'géographie'],
        },
    },
    ja: {
        blog: 'hellalquiz-ja',
        timeZone: 'Asia/Tokyo',
        from: '12:00',
        to: '22:30',
        perDay: { poll: 2, picture: 1, year: 1, fact: 1, daily: 1 },
        quotes: (s) => s.replace(/«\s*/g, '「').replace(/\s*»/g, '」'),
        text: {
            answer: ['投票してから答え合わせ →', '決まった？答えを見る →', '答えはこちら →'],
            photo: '写真',
            altFlag: 'ある国の国旗。どこの国？',
            altPlace: '有名な名所の写真。どこ？',
            yearTitle: '何年のできごと？',
            yearAsk: '調べる前に、予想を返信で教えてください。いちばん近い人の勝ち。',
            yearLink: '答え合わせをする →',
            factLink: { geo: '地理クイズをもっと →', sci: '科学クイズをもっと →', hist: '歴史クイズをもっと →', gen: '雑学クイズをもっと →', lit: '文学クイズをもっと →' },
            dailyTitle: 'デイリーチャレンジ',
            dailyBody: '全10問、今日はみんな同じ問題。遊んだら、スコアを添えてリブログしてください。',
            dailyTeaser: '今日の1問：',
            dailyLink: '今日のチャレンジで遊ぶ（無料・登録不要） →',
        },
        tags: {
            poll: ['クイズ', '雑学', 'アンケート', '投票', 'polls'],
            picture: ['クイズ', '雑学', 'アンケート', 'polls'],
            year: ['クイズ', '雑学', '年号'],
            fact: ['雑学', '豆知識', 'トリビア'],
            daily: ['デイリーチャレンジ', 'クイズ', '雑学', 'ゲーム'],
            geo: ['地理'], sci: ['科学'], hist: ['歴史'], gen: ['一般常識'], lit: ['文学', '本'],
            flag: ['国旗', '地理'], place: ['世界遺産', '旅行', '地理'],
        },
    },
    zh: {
        blog: 'hellalquiz-zh',
        // Tumblr is blocked in mainland China: its Chinese readers are mostly in Taiwan, Hong Kong, Singapore and abroad.
        timeZone: 'Asia/Taipei',
        from: '12:00',
        to: '22:30',
        perDay: { poll: 2, picture: 1, year: 1, fact: 1, daily: 1 },
        quotes: (s) => s.replace(/«\s*/g, '“').replace(/\s*»/g, '”'),
        text: {
            answer: ['先投票，再看答案 →', '选好了？看答案 →', '答案在这里 →'],
            photo: '图片',
            altFlag: '一面国旗。是哪个国家？',
            altPlace: '一处著名景点的照片。是哪里？',
            yearTitle: '猜猜是哪一年',
            yearAsk: '先别查，把你的答案写在回复里。最接近的人可以尽情炫耀。',
            yearLink: '看看猜对没有 →',
            factLink: { geo: '更多地理题 →', sci: '更多科学题 →', hist: '更多历史题 →', gen: '更多常识题 →', lit: '更多文学题 →' },
            dailyTitle: '每日挑战',
            dailyBody: '十道题，所有人都一样。玩完后带上你的分数转发吧。',
            dailyTeaser: '今天的其中一题：',
            dailyLink: '玩今天的挑战（免费，无需注册） →',
        },
        tags: {
            poll: ['问答', '冷知识', '投票', '中文', 'polls'],
            picture: ['问答', '冷知识', '投票', 'polls'],
            year: ['猜年份', '问答', '冷知识'],
            fact: ['冷知识', '你知道吗', '科普'],
            daily: ['每日挑战', '问答', '测验', '游戏'],
            geo: ['地理'], sci: ['科学'], hist: ['历史'], gen: ['常识'], lit: ['文学', '书'],
            flag: ['国旗', '地理'], place: ['名胜', '旅行', '地理'],
        },
    },
};
