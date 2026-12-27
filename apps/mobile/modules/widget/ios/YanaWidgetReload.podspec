Pod::Spec.new do |s|
  s.name           = 'YanaWidgetReload'
  s.version        = '1.0.0'
  s.summary        = 'Asks iOS to draw the widgets of Yana again'
  s.homepage       = 'https://github.com/mrahmadt/yana'
  s.license        = 'See the repository'
  s.author         = 'Yana'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '*.swift'
end
