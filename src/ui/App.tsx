/**
 * Milestone 0 shell. The studio interface arrives in milestone 3; until then this
 * page only states what exists, so nothing here pretends to vectorize.
 */
export function App() {
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 items-center border-b border-white/10 px-4 text-sm font-medium">
        VectorFlow Studio
      </header>
      <main className="flex flex-1 items-center justify-center p-8">
        <div className="max-w-md text-sm leading-6 text-white/60">
          <p className="text-white/90">The vectorization engine is not built yet.</p>
          <p className="mt-2">
            This build contains the project scaffold, the document model, the SVG serializer and the
            quality metrics. Run <code className="text-white/80">npm run corpus</code> to see the
            test corpus and baseline results.
          </p>
        </div>
      </main>
    </div>
  )
}
