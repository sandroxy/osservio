require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))
Pod::Spec.new do |s|
  s.name = 'OsservioReactNative'
  s.version = package.fetch('version')
  s.summary = package.fetch('description')
  s.homepage = 'https://github.com/sandroxy/osservio'
  s.license = { :type => 'Apache-2.0', :file => 'LICENSE' }
  s.authors = 'Osservio contributors'
  s.source = { :git => "#{s.homepage}.git" }
  s.platform = :ios, '15.1'
  s.source_files = 'ios/*.mm'
  s.vendored_frameworks = 'ios/Frameworks/OsservioBridge.xcframework'
  s.resources = 'ios/Resources/*.bundle'
  install_modules_dependencies(s)
end
