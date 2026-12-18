// Artwork for the quiz's Tumblr blogs, with Hellal drawn by the iOS app's own code: avatar, header, daily cards.
// In an empty folder:
//   cp <elhellal>/scripts/assets/quiz-tumblr/art.swift main.swift
//   swiftc -O -o render main.swift <elhellal-quiz-ios>/Shared/Mascot.swift && ./render
// Writes every language of `copy` below (add a row for a new one). The daily cards go, as JPEG, to elhellal-quiz/public/tumblr/<lang>-daily-<1-4>.jpg
// (Tumblr only takes images by URL from us); avatar and header are set by hand in the blog's settings.
import SwiftUI
import AppKit

struct Copy { var lang: String, brand: String, tagline: String, daily: String, dailySub: String, rtl = false }
let copy = [
    Copy(lang: "en", brand: "Hellal Quiz", tagline: "Trivia worth arguing about.", daily: "Daily\nchallenge", dailySub: "10 questions. Same for everyone."),
    Copy(lang: "ar", brand: "مسابقة الهلال", tagline: "أسئلة تشعل النقاش", daily: "تحدي\nاليوم", dailySub: "10 أسئلة، نفسها للجميع", rtl: true),
    Copy(lang: "es", brand: "Hellal Quiz", tagline: "Preguntas que dan que hablar.", daily: "Reto\ndiario", dailySub: "10 preguntas. Las mismas para todos."),
    Copy(lang: "fr", brand: "Hellal Quiz", tagline: "Des questions qui font débat.", daily: "Défi\ndu jour", dailySub: "10 questions. Les mêmes pour tous."),
    Copy(lang: "ja", brand: "Hellal Quiz", tagline: "誰かに出したくなる雑学クイズ", daily: "デイリー\nチャレンジ", dailySub: "全10問。みんな同じ問題。"),
    Copy(lang: "zh", brand: "Hellal Quiz", tagline: "值得争论的冷知识", daily: "每日\n挑战", dailySub: "10道题，人人相同。"),
    Copy(lang: "de", brand: "Hellal Quiz", tagline: "Fragen, über die man streiten kann.", daily: "Tägliche\nChallenge", dailySub: "10 Fragen. Für alle dieselben."),
    Copy(lang: "it", brand: "Hellal Quiz", tagline: "Domande che fanno discutere.", daily: "Sfida\ndel giorno", dailySub: "10 domande. Uguali per tutti."),
    Copy(lang: "ko", brand: "Hellal Quiz", tagline: "누군가에게 내고 싶은 상식 퀴즈", daily: "오늘의\n챌린지", dailySub: "10문제. 모두 같은 문제."),
    Copy(lang: "nl", brand: "Hellal Quiz", tagline: "Vragen om over te discussiëren.", daily: "Dagelijkse\nuitdaging", dailySub: "10 vragen. Voor iedereen dezelfde."),
    Copy(lang: "pl", brand: "Hellal Quiz", tagline: "Pytania, o które warto się spierać.", daily: "Wyzwanie\ndnia", dailySub: "10 pytań. Takie same dla wszystkich."),
    Copy(lang: "pt", brand: "Hellal Quiz", tagline: "Perguntas que dão o que falar.", daily: "Desafio\ndo dia", dailySub: "10 perguntas. As mesmas para todos."),
    Copy(lang: "ru", brand: "Hellal Quiz", tagline: "Вопросы, о которых хочется спорить.", daily: "Задание\nдня", dailySub: "10 вопросов. Одни для всех."),
    Copy(lang: "tr", brand: "Hellal Quiz", tagline: "Tartışmaya değer sorular.", daily: "Günün\nyarışması", dailySub: "10 soru. Herkes için aynı."),
]

let bg = Color(red: 0.07, green: 0.05, blue: 0.03)
let orange = Color(red: 1, green: 0.55, blue: 0.0)

/// The mascot at a chosen moment of its animation (t = 0 is mid-blink).
struct Pose: View {
    var mood: Mascot.Mood, size: CGFloat, t: Double = 1.1
    var body: some View {
        Canvas { ctx, sz in ctx.scaleBy(x: sz.height / 160, y: sz.height / 160); Mascot.draw(&ctx, mood: mood, t: t) }.frame(width: size * 0.75, height: size)
    }
}
struct Dots: View {
    var gap: CGFloat
    var body: some View {
        Canvas { c, s in
            var y: CGFloat = gap / 2
            while y < s.height { var x: CGFloat = gap / 2
                while x < s.width { c.fill(Path(ellipseIn: CGRect(x: x, y: y, width: 3, height: 3)), with: .color(.white.opacity(0.07))); x += gap }
                y += gap }
        }
    }
}
struct Avatar: View {
    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(red: 0.32, green: 0.20, blue: 0.62), Color(red: 0.14, green: 0.08, blue: 0.32)], startPoint: .top, endPoint: .bottom)
            Circle().fill(RadialGradient(colors: [.white.opacity(0.28), .clear], center: .center, startRadius: 0, endRadius: 240)).frame(width: 480, height: 480)
            Pose(mood: .idle, size: 440)
        }.frame(width: 512, height: 512)
    }
}
struct Bubble: View {
    var t: String, c: Color, r: Double
    var body: some View {
        Text(t).font(.system(size: 92, weight: .black, design: .rounded)).foregroundStyle(.white)
            .frame(width: 168, height: 168).background(RoundedRectangle(cornerRadius: 46).fill(c)).rotationEffect(.degrees(r))
    }
}
struct Header: View {
    var c: Copy
    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(red: 0.36, green: 0.23, blue: 0.70), Color(red: 0.13, green: 0.07, blue: 0.30)], startPoint: .topLeading, endPoint: .bottomTrailing)
            Dots(gap: 48)
            Bubble(t: "🌍", c: .blue.opacity(0.55), r: -12).offset(x: -800, y: -350)
            Bubble(t: "🏛️", c: .pink.opacity(0.5), r: 10).offset(x: -330, y: 270)
            Bubble(t: "🚀", c: .green.opacity(0.45), r: 12).offset(x: 800, y: -350)
            Bubble(t: "📚", c: .orange.opacity(0.6), r: -9).offset(x: 330, y: 270)
            VStack(spacing: 6) {
                Text(c.brand).font(.system(size: 210, weight: .black, design: .rounded)).foregroundStyle(.white)
                Text(c.tagline).font(.system(size: 84, weight: .bold, design: .rounded)).foregroundStyle(Color(red: 1, green: 0.8, blue: 0.35)).lineLimit(1).minimumScaleFactor(0.5).frame(maxWidth: 1000)
            }.offset(y: -150)
            Pose(mood: .thinking, size: 460).offset(x: -700, y: 190)
            Pose(mood: .celebrate, size: 460).offset(x: 700, y: 190)
        }.frame(width: 1920, height: 1080)
    }
}
struct Daily: View {
    var c: Copy
    var mood: Mascot.Mood, t: Double, c1: Color, c2: Color
    var body: some View {
        ZStack {
            LinearGradient(colors: [c1, c2], startPoint: .topLeading, endPoint: .bottomTrailing)
            Dots(gap: 40)
            HStack(spacing: 60) {
                Pose(mood: mood, size: 560, t: t)
                VStack(alignment: .leading, spacing: 14) {
                    Text(c.daily).font(.system(size: 124, weight: .black, design: .rounded)).foregroundStyle(.white).lineSpacing(-14).fixedSize()
                    Text(c.dailySub).font(.system(size: 36, weight: .bold, design: .rounded)).foregroundStyle(Color(red: 1, green: 0.84, blue: 0.42))
                }
            }.environment(\.layoutDirection, c.rtl ? .rightToLeft : .leftToRight)
        }.frame(width: 1280, height: 720)
    }
}
@MainActor func save(_ v: some View, _ name: String, _ scale: CGFloat = 1) {
    let r = ImageRenderer(content: v); r.scale = scale
    let rep = NSBitmapImageRep(cgImage: r.cgImage!)
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: name))
}
MainActor.assumeIsolated {
    func c(_ r: Double, _ g: Double, _ b: Double) -> Color { Color(red: r, green: g, blue: b) }
    save(Avatar(), "avatar.png")
    for l in copy {
        save(Header(c: l), "\(l.lang)-header.png")
        save(Daily(c: l, mood: .thinking, t: 1.1, c1: c(0.36,0.23,0.70), c2: c(0.13,0.07,0.30)), "\(l.lang)-daily-1.png")
        save(Daily(c: l, mood: .celebrate, t: 1.1, c1: c(0.05,0.45,0.48), c2: c(0.02,0.16,0.24)), "\(l.lang)-daily-2.png")
        save(Daily(c: l, mood: .wow, t: 1.1, c1: c(0.72,0.20,0.38), c2: c(0.27,0.06,0.20)), "\(l.lang)-daily-3.png")
        save(Daily(c: l, mood: .idle, t: 1.1, c1: c(0.16,0.36,0.75), c2: c(0.06,0.10,0.32)), "\(l.lang)-daily-4.png")
    }
}
