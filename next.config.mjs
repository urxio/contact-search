import { withWorkflow } from "workflow/next"

/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
}

const workflowConfig = withWorkflow(nextConfig)

export default async function config(phase, context) {
  const generated = await workflowConfig(phase, context)
  // Workflow supports Next >13, but emits configuration names introduced after
  // Next 14. Keep its webpack loader and map externals to this app's typed API.
  const { serverExternalPackages = [], turbopack, ...compatible } = generated
  const { runAfterProductionCompile, ...compiler } = compatible.compiler ?? {}
  return {
    ...compatible,
    compiler,
    experimental: {
      ...compatible.experimental,
      serverComponentsExternalPackages: [
        ...(compatible.experimental?.serverComponentsExternalPackages ?? []),
        ...serverExternalPackages,
      ],
    },
  }
}
