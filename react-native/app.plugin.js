const { withAppBuildGradle } = require('expo/config-plugins')

// A local Gradle library cannot repackage the SDK's AARs. Let the consuming
// application resolve the exact SDK directory relative to its own package.
module.exports = function withOsservio(config) {
  return withAppBuildGradle(config, config => {
    const build = config.modResults
    if (build.language !== 'groovy') throw new Error('Osservio requires the Groovy Android app template')
    const marker = '// Osservio development AARs'
    if (!build.contents.includes(marker)) {
      build.contents += `
${marker}
dependencies {
    def module = ["node", "--print", "require.resolve('@sandrox/osservio/package.json')"].execute(null, rootDir.parentFile)
    def manifest = module.text.trim()
    if (module.waitFor() != 0 || !manifest) throw new GradleException("Missing Osservio development package")
    implementation fileTree(dir: new File(new File(manifest).parentFile, "android/libs"), include: ["osservio-*.aar"])
}
`
    }
    return config
  })
}
