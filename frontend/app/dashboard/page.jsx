"use client";
import Link from "next/link";
import { useState } from "react";

import RepositoryList from "../../components/RepositoryList";
import RepositoryAnalyzer from "../../components/RepositoryAnalyzer";
import BackendStatus from "../../components/BackendStatus";
import AgentTaskRunner from "../../components/AgentTaskRunner";

export default function DashboardPage() {
  const [
    selectedRepository,
    setSelectedRepository,
  ] = useState(null);

  return (
    <main className="min-h-screen p-8">
      <div className="mx-auto max-w-6xl">
        <div className="mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold">
              RepoAssistant
            </h1>

            <p className="mt-2 text-gray-600">
              Select a repository to work with.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/dashboard/preview"
              className="inline-flex items-center rounded-lg border border-blue-700/60 bg-blue-950/60 px-4 py-2 text-sm font-medium text-blue-300 shadow-sm transition hover:bg-blue-900/60 hover:text-white"
            >
              Component Preview
            </Link>

            {/* Temporarily hidden for Phase 1 cleanup (implementations preserved at /dashboard/git and /dashboard/testing)
            <Link
              href="/dashboard/git"
              className="inline-flex items-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-blue-500"
            >
              Git Workflow →
            </Link>

            <Link
              href="/dashboard/testing"
              className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-slate-800"
            >
              Phase 8 Testing
            </Link>
            */}

            <div className="text-sm">
              <BackendStatus />
            </div>
          </div>
        </div>

        <RepositoryList
          onSelect={
            setSelectedRepository
          }
        />

        {selectedRepository && (
          <>
            <div className="mt-8 rounded-xl border p-6">
              <h2 className="text-xl font-semibold">
                Selected Repository
              </h2>

              <p className="mt-3">
                {
                  selectedRepository.fullName
                }
              </p>

              <p className="mt-2 text-sm text-gray-500">
                Owner:{" "}
                {
                  selectedRepository.owner
                }
              </p>

              <p className="mt-2 text-sm text-gray-500">
                Default branch:{" "}
                {
                  selectedRepository.defaultBranch
                }
              </p>
            </div>

            <RepositoryAnalyzer
              key={selectedRepository.fullName}
              owner={selectedRepository.owner}
              repo={selectedRepository.name}
            />

            <AgentTaskRunner
              repository={selectedRepository}
            />
          </>
        )}
      </div>
    </main>
  );
}