import { KNOWN_CITIES } from "@/core/search";
import { Chat } from "./chat";

const REPO_URL = "https://github.com/jerostax/home-search-ai";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between px-6">
        <span className="text-[15px] font-medium">home-search-ai</span>
        <a
          href={REPO_URL}
          className="rounded-md px-2 py-1 text-sm text-ink-2 transition-colors duration-150 ease-out hover:bg-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          Code source
        </a>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-6 pt-12 pb-16 sm:pt-16">
        <div className="flex flex-col gap-4">
          <h1 className="max-w-2xl text-3xl leading-[1.15] font-medium tracking-[-0.01em] text-balance sm:text-4xl">
            Décrivez le logement que vous cherchez, l&apos;assistant fouille les annonces
          </h1>
          <p className="max-w-xl text-lg leading-7 text-ink-2">
            300 annonces fictives dans {KNOWN_CITIES.length} villes. Claude traduit votre demande en recherches,
            puis ne cite que les annonces qu&apos;il a trouvées.
          </p>
        </div>
        <Chat />
      </main>

      <footer className="mx-auto w-full max-w-3xl px-6 pb-10">
        <dl className="grid gap-6 border-t border-line pt-6 text-sm sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <dt className="font-medium">Filtres exacts</dt>
            <dd className="text-ink-2">Ville, budget, pièces, surface et équipements, appliqués en SQL</dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="font-medium">Similarité de sens</dt>
            <dd className="text-ink-2">« Lumineux », « calme » : comparés aux descriptions par embeddings</dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="font-medium">Citations vérifiées</dt>
            <dd className="text-ink-2">Chaque référence citée renvoie à une annonce réellement trouvée</dd>
          </div>
        </dl>
      </footer>
    </div>
  );
}
