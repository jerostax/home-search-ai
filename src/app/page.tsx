import { Chat } from "./chat";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-16">
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">home-search-ai</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          Recherche en langage naturel parmi 300 annonces immobilières fictives. Claude transforme votre
          demande en recherches (filtres exacts + similarité de sens) et ne cite que des annonces trouvées.
        </p>
      </header>
      <Chat />
    </main>
  );
}
