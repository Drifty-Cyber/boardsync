import type { Metadata } from "next";
import { Gabarito, Shantell_Sans } from "next/font/google";
import { AuthLinks } from "@/components/landing/auth-links";
import { DemoLoader } from "@/components/landing/demo-loader";
import { Shot } from "@/components/landing/shot";
import boardDark from "@/components/landing/shots/board-dark.webp";
import boardLight from "@/components/landing/shots/board-light.webp";
import cardDark from "@/components/landing/shots/card-dark.webp";
import cardLight from "@/components/landing/shots/card-light.webp";
import phoneDark from "@/components/landing/shots/phone-dark.webp";
import phoneLight from "@/components/landing/shots/phone-light.webp";
import "./landing.css";

const display = Gabarito({ variable: "--font-display", subsets: ["latin"] });
const hand = Shantell_Sans({ variable: "--font-hand", subsets: ["latin"] });

const REPO = "https://github.com/Drifty-Cyber/boardsync";
const description = "A kanban board that several people edit at the same time. See each other's cursors, keep working offline, and merge when the connection returns.";

export const metadata: Metadata = {
  title: "Boardsync: move cards together, even offline",
  description,
  openGraph: { title: "Move cards together. Even offline.", description, siteName: "Boardsync", type: "website" },
  twitter: { card: "summary_large_image" },
};

const PROBLEMS = [
  {
    colour: "butter",
    title: "Two people edit while one is offline",
    wrong: "Tobi's train goes into a tunnel. He keeps moving cards, and so does Ines at her desk. Some of them are the same cards.",
    answer:
      "Each board is a Yjs document. When Tobi reconnects, both sides compare what they have and send only what is missing. A card's list and position are saved as one value, so a card moved in two places ends up in one of them, never both.",
    proof: "One test cuts a browser's connection, edits both copies, reconnects and checks that they match. Others race moves, renames and archiving of the same card over real sockets.",
    link: ["How conflicts are resolved", "docs/adr/0003-conflict-resolution.md"],
  },
  {
    colour: "coral",
    title: "Someone is removed while the board is open",
    wrong: "Checking access when the page loads is not enough. The board is still on their screen, and still updating.",
    answer:
      "Removing a member sends a message through Postgres to the realtime server, which closes their connection. To get back in, the browser needs a new ticket. A ticket works once, for 60 seconds, and only for people who still have access.",
    proof: "A test removes a member who is looking at the board. It checks that the page shuts, that its offline copy is deleted, and that later edits never arrive.",
    link: ["How sockets are checked", "docs/adr/0004-websocket-auth.md"],
  },
  {
    colour: "mint",
    title: "The server stops in the middle of an edit",
    wrong: "The realtime server holds open boards in memory. A crash or a deploy empties it.",
    answer:
      "Edits are written to Postgres in small batches, and folded into one saved copy as they add up. If the server stops before a batch is written, those edits are still in the browser that made them, and are sent again on reconnect.",
    proof: "Tests restart the server and drop its database connection between edits, then check that the board is complete.",
    link: ["How boards are saved", "docs/adr/0006-crdt-persistence.md"],
  },
] as const;

function Pointer({ name, className }: { name: string; className: string }) {
  return (
    <span className={`pointer ${className}`}>
      <svg width="22" height="26" viewBox="0 0 16 20">
        <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" />
      </svg>
      <span>{name}</span>
    </span>
  );
}

export default function Home() {
  return (
    <div className={`wall ${display.variable} ${hand.variable}`}>
      <a href="#main" className="skip">
        Skip to the page
      </a>
      <header className="top">
        <span className="name">Boardsync</span>
        <nav aria-label="Page">
          <a href="#try">Try it</a>
          <a href="#problems">Hard parts</a>
          <a href={REPO}>Code on GitHub</a>
        </nav>
      </header>

      <main id="main">
        <section className="hero">
          <div className="tray tray-lead">
            <div className="paper white lead">
              <h1>Move cards together. Even offline.</h1>
              <p>
                Boardsync is a kanban board that several people edit at the same time. You see each other&apos;s cursors, and changes made without a connection merge when it
                comes back.
              </p>
              <AuthLinks />
            </div>
          </div>

          <div className="tray tray-doing" aria-hidden>
            <p className="tray-name">Doing</p>
            <div className="paper coral">Borrow the tea urn</div>
            <div className="slot" />
            <div className="paper white">Playlist: nothing after ten</div>
            <div className="paper mint wide">Bunting between the lamp posts</div>
            <Pointer name="Tobi" className="tobi" />
          </div>

          <div className="tray tray-done" aria-hidden>
            <p className="tray-name">Done</p>
            <div className="paper sky">Road closure form sent</div>
            <div className="carried">
              <div className="paper butter">Print the posters, two colours</div>
              <Pointer name="Ines" className="ines" />
            </div>
            <div className="paper white after">Rain plan: the church hall</div>
          </div>
        </section>

        <section id="try" className="tray try" aria-labelledby="try-title">
          <div className="intro">
            <h2 id="try-title">Take one copy offline</h2>
            <p>
              Two copies of one board. Move a card in either and the other follows. Then take Tobi offline, change both, and reconnect.
            </p>
            <p className="small" id="demo-keys">
              Drag cards, or pick one and use the arrows.
            </p>
          </div>
          <DemoLoader />
          <p className="small note">
            This runs the app&apos;s real document and merge code (Yjs), in this page&apos;s memory. Only the network between the two copies is left out. Nothing is sent or saved.
          </p>
        </section>

        <section id="problems" aria-labelledby="problems-title">
          <h2 id="problems-title" className="on-wall">
            Three things that were hard
          </h2>
          <div className="lanes">
            <div className="lane-names" aria-hidden>
              <span>What goes wrong</span>
              <span>What Boardsync does</span>
              <span>How it is tested</span>
            </div>
            {PROBLEMS.map((p) => (
              <article key={p.title} className={`row row-${p.colour}`}>
                <div className={`paper ${p.colour}`}>
                  <h3>{p.title}</h3>
                  <p>{p.wrong}</p>
                </div>
                <div className="paper white">
                  <h4>What Boardsync does</h4>
                  <p>{p.answer}</p>
                  <a href={`${REPO}/blob/main/${p.link[1]}`}>{p.link[0]}</a>
                </div>
                <div className="paper white">
                  <h4>How it is tested</h4>
                  <p>{p.proof}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="photos" aria-labelledby="photos-title">
          <div className="photos-text">
            <h2 id="photos-title" className="on-wall">
              The app itself
            </h2>
            <p>Screenshots of the running app. The street party and its people are made up.</p>
          </div>
          <figure className="photo photo-board">
            <Shot
              light={boardLight}
              dark={boardDark}
              sizes="(min-width: 1000px) 860px, 94vw"
              alt="A board called Street party with the lists To do, Doing and Done. Two other people are viewing. One card is outlined in green because Tobi has it open, and Mara's named cursor is on the board."
            />
            <figcaption>Tobi has a card open, Mara is pointing at something</figcaption>
          </figure>
          <figure className="photo photo-card">
            <Shot
              light={cardLight}
              dark={cardDark}
              sizes="(min-width: 1000px) 480px, 86vw"
              alt="An open card, Borrow the tea urn from the school, with a description and one comment each from Tobi and Mara."
            />
            <figcaption>A card, with a description two people can type in at once</figcaption>
          </figure>
          <figure className="photo photo-phone">
            <Shot light={phoneLight} dark={phoneDark} sizes="(min-width: 1000px) 250px, 60vw" alt="The same board on a phone, showing the To do list and part of the Doing list." />
            <figcaption>The same board on a phone</figcaption>
          </figure>
        </section>

        <section className="tray last" aria-labelledby="last-title">
          <div>
            <h2 id="last-title">Start a board, or read the code</h2>
            <p>
              Boardsync is a portfolio project: a Next.js app with its own API, a WebSocket server in TypeScript, and one Postgres database. The repository has the tests and the
              reasons behind each decision.
            </p>
          </div>
          <div className="last-links">
            <AuthLinks />
            <a href={REPO}>Code on GitHub</a>
          </div>
        </section>
      </main>
    </div>
  );
}
