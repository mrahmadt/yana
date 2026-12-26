Pod::Spec.new do |s|
  s.name           = 'HomeDirect'
  s.version        = '1.0.0'
  s.summary        = 'Lets the web view go straight to the person\'s own server at home'
  s.homepage       = 'https://github.com/mrahmadt/yana'
  s.license        = 'See the repository'
  s.author         = 'Yana'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '*.swift'
end
